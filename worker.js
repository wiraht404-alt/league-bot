import { DurableObject } from "cloudflare:workers";

const TEAMS = "آلمان,اسپانیا,برزیل,آرژانتین,فرانسه,انگلیس,پرتغال,هلند,بلژیک,کرواسی,مراکش,ایران,ژاپن,اروگوئه,مکزیک,آمریکا".split(",");
const BACK = "🔙 منو", GUIDE = "❓ راهنما", FAN = "👤 فقط رأی می‌دهم";
const MENU = {
  owner: ["➕ ساخت دسته", "📋 دسته‌ها"],
  admin: ["📅 ثبت بازی", "🏁 ثبت نتیجه", "🧾 رسیدها", "📣 بیانیه‌ها", "🗳 رأی", "👥 اعضا", "🗑 حذف تیم", "💳 شماره کارت", "📊 جدول"],
  user: ["📊 تیم من", "🗳 رأی", "⚽ خرید گل", "📣 ارسال بیانیه", "📊 جدول"],
  fan: ["🗳 رأی", "📊 جدول"]
};
const HELP = {
  owner: "ربات را ادمین کانال کنید و در کانال /id بفرستید. مدیر هم در چت خصوصی /id بفرستد. سپس «ساخت دسته» را بزنید.",
  admin: "اول شماره کارت را ثبت کنید. بازی را حداقل ۱۲ ساعت قبل ثبت کنید؛ رأی‌گیری ۲۴ ساعت آخر پیش از زمان بازی باز است. «ثبت نتیجه» برای نتایج قبلی لیگ است.",
  fan: "با دکمه‌ی «رأی» به هر بازی یک رأی بدهید.",
  user: "هر ۵ رأی = ۱ گل. برای هر بازی یک رأی دارید. گل خریداری‌شده پس از تأیید رسید اضافه می‌شود."
};
const digits = s => s.replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
const when = t => new Date(t).toLocaleString("fa-IR", { timeZone: "Asia/Tehran" });

// بسته‌های گل: تعداد → قیمت (تومان)
const PACKS = { 40: 13000, 60: 18000, 80: 24000, 100: 30000 };
const label = n => `${n} گل - ${PACKS[n] / 1000} هزار تومان`;

const handlers = {
  async handle(chat, m) {
    const raw = (m.aux_data?.button_id || m.text || "").trim();
    if (raw === "/id") return this.send(chat, "شناسه: " + chat);
    if (!chat.startsWith("b0")) return;
    const key = chat + m.message_id + raw;
    if (this.one("SELECT id FROM seen WHERE id=?", key)) return;
    this.q("INSERT INTO seen VALUES(?)", key);

    const owner = chat === this.env.OWNER_ID;
    // فوروارد پیام کانال توسط مالک = گرفتن شناسه‌ی کانال
    if (owner && m.forwarded_from) return this.send(chat, "شناسه: " + (m.forwarded_from.from_chat_id || "پیدا نشد"));
    // تست نظرسنجی روبیکا (فقط مالک)
    if (owner && raw.startsWith("/poll")) {
      const id = raw.split(/\s+/)[1];
      const r = await fetch(`https://botapi.rubika.ir/v3/${this.env.TOKEN}/${id ? "getPollStatus" : "sendPoll"}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(id ? { poll_id: id } : { chat_id: chat, question: "تست: کدام تیم؟", options: ["ایران", "برزیل"] })
      });
      return this.send(chat, await r.text());
    }
    const boss = this.one("SELECT * FROM groups WHERE admin=?", chat);
    const me = this.one("SELECT * FROM members WHERE user=?", chat);
    const role = owner ? "owner" : boss ? "admin" : me ? (me.team ? "user" : "fan") : null;
    const menu = role && [...MENU[role], GUIDE];
    const say = (text, buttons) => this.send(chat, text, buttons || menu || undefined);
    const code = boss?.code || me?.code;
    const g = code && this.one("SELECT * FROM groups WHERE code=?", code);
    const saved = this.one("SELECT data FROM state WHERE user=?", chat);
    let st = saved && JSON.parse(saved.data);
    this.q("DELETE FROM state WHERE user=?", chat);
    const keep = s => this.q("INSERT OR REPLACE INTO state VALUES(?,?)", chat, JSON.stringify(s));

    if (!role) {
      if (st?.join) {
        if (raw === FAN) {
          this.q("INSERT INTO members VALUES(?,?,NULL)", chat, st.join);
          return say("✅ ثبت شد. موقع بازی «رأی» را بزنید.", [...MENU.fan, GUIDE]);
        }
        if (!TEAMS.includes(raw)) { keep(st); return say("از دکمه‌ها انتخاب کنید"); }
        try { this.q("INSERT INTO members VALUES(?,?,?)", chat, st.join, raw); }
        catch { return say("این تیم گرفته شده. کد را دوباره بفرستید."); }
        return say(`✅ تیم ${raw} برای شما ثبت شد`, [...MENU.user, GUIDE]);
      }
      const found = this.one("SELECT * FROM groups WHERE code=?", digits(raw));
      if (!found) return say("کد دسته‌ی خود را وارد کنید");
      const taken = this.q("SELECT team FROM members WHERE code=? AND team IS NOT NULL", found.code).map(x => x.team);
      keep({ join: found.code });
      return say(`کانال: ${found.name}\nتیم خود را انتخاب کنید:`, [FAN, ...TEAMS.filter(t => !taken.includes(t))]);
    }

    if (raw === "/start" || raw === BACK) return say("منوی اصلی");
    if (raw === GUIDE) return say(HELP[role]);

    const act = raw.match(/^(✅|❌) (رسید|بیانیه) (\d+)$/);
    if (act && boss) {
      const [, ok, kind, id] = act, yes = ok === "✅";
      if (kind === "رسید") {
        const o = this.one("SELECT * FROM orders WHERE id=? AND code=? AND status='wait'", +id, code);
        if (!o) return say("این رسید قبلاً بررسی شده");
        const open = this.one("SELECT id FROM matches WHERE id=? AND stage=1", o.match);
        if (yes && !open) return say("بازی بسته شده؛ رسید را رد کنید و مبلغ را برگردانید.");
        this.q("UPDATE orders SET status=? WHERE id=?", yes ? "ok" : "no", o.id);
        if (yes) await this.live(o.match);
        await this.send(o.user, yes ? `✅ ${o.goals} گل به تیم شما اضافه شد` : "❌ رسید شما رد شد. با مدیر تماس بگیرید.");
      } else {
        const n = this.one("SELECT * FROM news WHERE id=? AND code=?", +id, code);
        if (!n) return say("پیدا نشد");
        this.q("DELETE FROM news WHERE id=?", n.id);
        if (yes) await this.send(g.channel, "📣 " + n.text);
        await this.send(n.user, yes ? "✅ بیانیه منتشر شد" : "❌ بیانیه رد شد");
      }
      return say("انجام شد");
    }

    if (MENU[role].includes(raw)) st = { cmd: raw, a: [] };
    else if (st?.cmd) st.a.push(m.file ? "file" : raw);
    if (!st?.cmd) {
      const vote = raw.match(/^رأی به (.+)$/);
      const match = code && vote && this.openMatch(code, null);
      if (match && [match.t1, match.t2].includes(vote[1])) {
        this.q("INSERT OR IGNORE INTO votes VALUES(?,?,?)", match.id, chat, vote[1]);
        await this.live(match.id);
        return say("🗳 رأی شما ثبت شده است (هر بازی یک رأی)");
      }
      return say("از دکمه‌ها استفاده کنید");
    }

    const { cmd, a } = st;
    if (cmd === "⚽ خرید گل" && !(g.card && this.openMatch(code, me.team))) return say("الان بازی باز ندارید یا مدیر شماره کارت را ثبت نکرده.");
    if (cmd === "⚽ خرید گل" && a.length && !PACKS[parseInt(a[0])]) return say("بسته را از دکمه‌ها انتخاب کنید");
    if (cmd === "💳 شماره کارت" && !a.length) a.push("0"); // قیمت‌ها ثابت‌اند؛ فقط کارت پرسیده می‌شود
    const step = this.steps(cmd, a, code)[a.length];
    if (step) {
      let [text, options = []] = step;
      if (cmd === "📅 ثبت بازی" && a.length < 2) options = TEAMS.filter(t => t !== a[0]); // حتی تیم بدون صاحب
      if (cmd === "⚽ خرید گل" && !a.length) { text = "کدام بسته؟"; options = Object.keys(PACKS).map(label); }
      if (cmd === "⚽ خرید گل" && a.length === 1) text = `مبلغ: ${PACKS[parseInt(a[0])]} تومان\nکارت: ${g.card}\n${text}`;
      keep(st);
      return say(text, [...options, BACK]);
    }

    switch (cmd) {
      case "➕ ساخت دسته": {
        let c;
        do c = String(1000 + crypto.getRandomValues(new Uint32Array(1))[0] % 9000);
        while (this.one("SELECT code FROM groups WHERE code=?", c));
        this.q("INSERT INTO groups VALUES(?,?,?,?,0,'')", c, a[0], a[1], a[2]);
        return say("✅ کد دسته: " + c);
      }
      case "📋 دسته‌ها":
        return say(this.q("SELECT * FROM groups").map(x => `${x.name} | کد ${x.code}\nمدیر: ${x.admin}`).join("\n\n") || "خالی");
      case "📅 ثبت بازی": {
        const h = +digits(a[2]);
        if (!(h >= 12) || a[0] === a[1]) return say("اطلاعات درست نیست");
        const { id } = this.one("INSERT INTO matches(code,t1,t2,at,g1,g2,stage) VALUES(?,?,?,?,0,0,0) RETURNING id", code, a[0], a[1], Date.now() + h * 36e5);
        await this.send(g.channel, await this.write("اعلامیه‌ی بازی", `⚽ ${a[0]} - ${a[1]}\n🕒 ${when(Date.now() + h * 36e5)}`));
        const error = await this.live(id);
        return say(error ? "بازی ثبت شد ولی در کانال ارسال نشد. شناسه‌ی کانال و ادمین بودن ربات را بررسی کنید.\n" + error : "✅ بازی ثبت و اعلام شد");
      }
      case "🏁 ثبت نتیجه": {
        const g1 = +digits(a[1]), g2 = +digits(a[3]);
        if (!(g1 >= 0 && g2 >= 0)) return say("عدد وارد کنید");
        this.q("INSERT INTO matches(code,t1,t2,at,g1,g2,stage) VALUES(?,?,?,?,?,?,2)", code, a[0], a[2], Date.now(), g1, g2);
        return say("✅ ثبت شد\n" + this.table(code));
      }
      case "🗑 حذف تیم":
        this.q("DELETE FROM members WHERE code=? AND team=?", code, a[0]);
        return say("✅ حذف شد");
      case "💳 شماره کارت":
        this.q("UPDATE groups SET card=? WHERE code=?", a[1], code);
        return say("✅ ثبت شد");
      case "👥 اعضا":
        return say(this.q("SELECT team FROM members WHERE code=? AND team IS NOT NULL", code).map(x => x.team).join("\n") || "عضوی نیست");
      case "📊 جدول":
        return say(this.table(code));
      case "📊 تیم من": {
        const x = this.openMatch(code, me.team);
        return say(`تیم: ${me.team}\n${x ? `بازی: ${x.t1} - ${x.t2}\n${when(x.at)}` : "بازی باز ندارید"}\n\n${this.table(code)}`);
      }
      case "🗳 رأی": {
        const x = this.openMatch(code, null);
        return x ? say(`${x.t1} - ${x.t2}`, [`رأی به ${x.t1}`, `رأی به ${x.t2}`, BACK]) : say("رأی‌گیری باز نیست");
      }
      case "⚽ خرید گل": {
        if (a[1] !== "file") { keep({ cmd, a: [a[0]] }); return say("عکس رسید را بفرستید", [BACK]); }
        const x = this.openMatch(code, me.team);
        const { id } = this.one("INSERT INTO orders(code,user,match,team,goals,msg,status) VALUES(?,?,?,?,?,?,'wait') RETURNING id", code, chat, x.id, me.team, parseInt(a[0]), String(m.message_id));
        await this.api("forwardMessage", { from_chat_id: chat, message_id: String(m.message_id), to_chat_id: g.admin });
        await this.send(g.admin, `🧾 رسید ${id}: ${me.team}، ${parseInt(a[0])} گل، ${PACKS[parseInt(a[0])]} تومان`, [`✅ رسید ${id}`, `❌ رسید ${id}`, BACK]);
        return say("رسید برای مدیر ارسال شد");
      }
            case "🧾 رسیدها": {
        const list = this.q("SELECT * FROM orders WHERE code=? AND status='wait' LIMIT 5", code);
        return say(list.map(o => `رسید ${o.id}: ${o.team}، ${o.goals} گل`).join("\n") || "رسیدی نیست",
          list.length ? [...list.flatMap(o => [`✅ رسید ${o.id}`, `❌ رسید ${o.id}`]), BACK] : undefined);
      }
      case "📣 ارسال بیانیه": {
        this.q("INSERT INTO news(code,user,text) VALUES(?,?,?)", code, chat, `${me.team}:\n${a[0]}`);
        return say("برای تأیید مدیر ارسال شد");
      }
      case "📣 بیانیه‌ها": {
        const list = this.q("SELECT * FROM news WHERE code=? LIMIT 3", code);
        return say(list.map(n => `بیانیه ${n.id}\n${n.text}`).join("\n\n") || "بیانیه‌ای نیست",
          list.length ? [...list.flatMap(n => [`✅ بیانیه ${n.id}`, `❌ بیانیه ${n.id}`]), BACK] : undefined);
      }
    }
  }

  ,
  async tick() {
    const now = Date.now();
    for (const x of this.q("SELECT m.*,g.channel FROM matches m JOIN groups g USING(code) WHERE (stage=0 AND at<=?) OR (stage=1 AND at<=?)", now + 864e5, now)) {
      if (x.stage === 0) {
        this.q("UPDATE matches SET stage=1 WHERE id=?", x.id);
        await this.send(x.channel, `🗳 رأی‌گیری ${x.t1} - ${x.t2} باز شد.\nدر چت خصوصی ربات «رأی» را بزنید.\nپایان: ${when(x.at)}`);
        continue;
      }
      const g1 = this.score(x.id, x.t1).goals, g2 = this.score(x.id, x.t2).goals;
      this.q("UPDATE matches SET stage=2,g1=?,g2=? WHERE id=?", g1, g2, x.id);
      await this.live(x.id);
      await this.send(x.channel, await this.write("نتیجه‌ی پایانی بازی", `🏁 ${x.t1} ${g1} - ${g2} ${x.t2}`) + "\n\n📊 جدول\n" + this.table(x.code));
    }
  }
};

export class League extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    [
      "groups(code TEXT PRIMARY KEY,name TEXT,admin TEXT,channel TEXT,price INT,card TEXT)",
      "members(user TEXT PRIMARY KEY,code TEXT,team TEXT,UNIQUE(code,team))",
      "matches(id INTEGER PRIMARY KEY,code TEXT,t1 TEXT,t2 TEXT,at INT,g1 INT,g2 INT,stage INT)",
      "votes(match INT,user TEXT,team TEXT,PRIMARY KEY(match,user))",
      "orders(id INTEGER PRIMARY KEY,code TEXT,user TEXT,match INT,team TEXT,goals INT,msg TEXT,status TEXT)",
      "news(id INTEGER PRIMARY KEY,code TEXT,user TEXT,text TEXT)",
      "state(user TEXT PRIMARY KEY,data TEXT)",
      "seen(id TEXT PRIMARY KEY)"
    ].forEach(t => this.q("CREATE TABLE IF NOT EXISTS " + t));
    try { this.q("ALTER TABLE matches ADD COLUMN msg TEXT"); } catch {} // ستون پیام زنده
  }
  q(sql, ...p) { return this.ctx.storage.sql.exec(sql, ...p).toArray(); }
  one(sql, ...p) { return this.q(sql, ...p)[0]; }

  async api(method, body) {
    const r = await fetch(`https://botapi.rubika.ir/v3/${this.env.TOKEN}/${method}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    });
    const out = await r.text();
    console.log(method, out);
    try { return JSON.parse(out); } catch { return { status: out }; }
  }
  send(chat_id, text, buttons) {
    const body = { chat_id, text };
    if (buttons) {
      const rows = [];
      for (let i = 0; i < buttons.length; i += 2)
        rows.push({ buttons: buttons.slice(i, i + 2).map(b => ({ id: b, type: "Simple", button_text: b })) });
      body.chat_keypad = { rows, resize_keyboard: true };
      body.chat_keypad_type = "New";
    }
    return this.api("sendMessage", body);
  }

  // هوش مصنوعی فقط متن می‌نویسد؛ اعداد و نتیجه از کد می‌آیند
  async write(topic, facts) {
    try {
      const r = await this.env.AI.run("@cf/google/gemma-4-26b-a4b-it", {
        messages: [{ role: "system", content: "یک متن کوتاه و رسمی فارسی برای کانال فوتبال بنویس. هیچ عدد یا خبری از خودت اضافه نکن." }, { role: "user", content: topic + "\n" + facts }],
        max_tokens: 1000
      });
      const t = r.response || r.choices?.[0]?.message?.content;
      return (t ? t.trim() + "\n\n" : "") + facts;
    } catch (e) {
      console.log("AI", e.message);
      return topic + "\n" + facts;
    }
  }

  table(code) {
    const t = {};
    const row = n => (t[n] ||= { n, p: 0, f: 0, a: 0 });
    this.q("SELECT team FROM members WHERE code=? AND team IS NOT NULL", code).forEach(m => row(m.team));
    for (const m of this.q("SELECT * FROM matches WHERE code=? AND stage=2", code)) {
      const x = row(m.t1), y = row(m.t2);
      x.f += m.g1; x.a += m.g2; y.f += m.g2; y.a += m.g1;
      x.p += m.g1 > m.g2 ? 3 : m.g1 === m.g2 ? 1 : 0;
      y.p += m.g2 > m.g1 ? 3 : m.g1 === m.g2 ? 1 : 0;
    }
    return Object.values(t).sort((a, b) => b.p - a.p || (b.f - b.a) - (a.f - a.a) || b.f - a.f)
      .map((r, i) => `${i + 1}. ${r.n} | امتیاز ${r.p} | زده ${r.f} | خورده ${r.a} | تفاضل ${r.f - r.a}`).join("\n") || "جدول خالی است";
  }

  score(match, team) {
    const votes = this.one("SELECT COUNT(*) n FROM votes WHERE match=? AND team=?", match, team).n;
    const bought = this.one("SELECT COALESCE(SUM(goals),0) n FROM orders WHERE match=? AND team=? AND status='ok'", match, team).n;
    return { votes, bought, goals: Math.floor(votes / 5) + bought };
  }

  // یک پیام در کانال که مدام ویرایش می‌شود
  async live(id) {
    const x = this.one("SELECT m.*,g.channel FROM matches m JOIN groups g USING(code) WHERE id=?", id);
    const line = t => { const s = this.score(id, t); return `${t}: ${s.goals} گل (${s.votes} رأی، ${s.bought} گل خریداری‌شده)`; };
    const text = `${x.stage === 2 ? "🏁 پایان بازی" : "🔴 وضعیت زنده"}\n⚽ ${x.t1} - ${x.t2}\n\n${line(x.t1)}\n${line(x.t2)}\n\n🕒 ${when(x.at)}`;
    if (x.msg) {
      const r = await this.api("editMessageText", { chat_id: x.channel, message_id: x.msg, text });
      if (r.status === "OK") return null;
    }
    const r = await this.api("sendMessage", { chat_id: x.channel, text });
    if (r.status !== "OK") return JSON.stringify(r);
    this.q("UPDATE matches SET msg=? WHERE id=?", String(r.data?.message_id || ""), id);
    return null;
  }

  openMatch(code, team) {
    return this.one("SELECT * FROM matches WHERE code=? AND stage=1 AND at>? AND (? IS NULL OR t1=? OR t2=?) ORDER BY at", code, Date.now(), team, team, team);
  }

  steps(cmd, a, code) {
    const teams = () => this.q("SELECT team v FROM members WHERE code=? AND team IS NOT NULL", code ?? null).map(x => x.v);
    const goals = ["0", "1", "2", "3", "4", "5"];
    return ({
      "➕ ساخت دسته": [["اسم کانال:"], ["شناسه‌ی مدیر:"], ["شناسه‌ی کانال:"]],
      "📅 ثبت بازی": [["تیم اول:", teams()], ["تیم دوم:", teams().filter(t => t !== a[0])], ["چند ساعت دیگر؟ (حداقل ۱۲)", ["12", "24", "48"]]],
      "🏁 ثبت نتیجه": [["تیم اول:", teams()], ["گل تیم اول:", goals], ["تیم دوم:", teams().filter(t => t !== a[0])], ["گل تیم دوم:", goals]],
      "🗑 حذف تیم": [["کدام تیم؟", teams()]],
      "💳 شماره کارت": [["قیمت هر گل (تومان):"], ["شماره کارت و نام صاحب کارت:"]],
      "⚽ خرید گل": [["چند گل؟", ["1", "2", "3"]], ["مبلغ را واریز کنید و عکس رسید را بفرستید."]],
      "📣 ارسال بیانیه": [["متن بیانیه:"]]
    })[cmd] || [];
  }
}
Object.assign(League.prototype, handlers);

const stub = env => env.BOT.get(env.BOT.idFromName("main"));

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!env.TOKEN || !env.SECRET) return new Response("TOKEN و SECRET رو تنظیم کن");
    if (url.pathname === `/setup/${env.SECRET}`) {
      const results = [];
      for (const type of ["ReceiveUpdate", "ReceiveInlineMessage"]) {
        const r = await fetch(`https://botapi.rubika.ir/v3/${env.TOKEN}/updateBotEndpoints`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: `${url.origin}/hook/${env.SECRET}`, type })
        });
        results.push(await r.text());
      }
      return new Response(results.join("\n"));
    }
    if (req.method === "POST" && url.pathname.startsWith(`/hook/${env.SECRET}`)) {
      const body = await req.json().catch(() => ({}));
      const u = body.update, i = body.inline_message;
      if (u?.type === "NewMessage") await stub(env).handle(u.chat_id, u.new_message);
      else if (i) await stub(env).handle(i.chat_id, i);
      return Response.json({ status: "OK" });
    }
    return new Response("Bot is running");
  },
  async scheduled(event, env) { await stub(env).tick(); }
};
