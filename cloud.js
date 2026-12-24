// Firebase layer for the pricing page (GitHub Pages version).
// It gives the page the same small API it uses inside Claude: claude.use("db") -> doc(path).get()/set(),
// and claude.use("downloads") -> save({filename, data}).
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword, onAuthStateChanged, signOut, sendPasswordResetEmail } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getDatabase, ref, get, set, remove, onValue, onDisconnect, push, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

const $ = (id) => document.getElementById(id);
// ---------- profile pictures: avatars/<uid> = { p: dataURL, n: name } ----------
const AV = { byUid: {}, byName: {} };
const avKey = (n) => String(n || "").trim().toLowerCase();
const avOf = (name, uid) => (uid && AV.byUid[uid]) || AV.byName[avKey(name)] || "";
const avEsc = (x) => String(x ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
window.avFace = (name, uid) => { const p = avOf(name, uid); return p ? `<img class="av-img" src="${p}" alt="">` : avEsc(String(name || "?").trim().charAt(0).toUpperCase()); };
window.avMini = (name) => { const p = avOf(name); return p ? `<img class="av-mini" src="${p}" alt="">` : ""; };
// ---------- permissions: each section and the database documents it writes ----------
const PERMS = [
  ["fares", "الأسعار", ["fares", "flights", "explocks"]], ["iata", "ضرايب IATA", ["iata"]], ["excess", "الوزن الزائد", ["excess"]],
  ["settings", "الريت والإعدادات", ["settings", "roe", "roehist", "reprates"]], ["agreement", "الاتفاقيات", ["agreement"]],
  ["pen", "الغرامات", ["pensettings", "penmeta", "penex-"]], ["prop", "المقترحات", ["proposals"]], ["reports", "التقارير", []], ["users", "المستخدمين", []],
];
const PRESETS = { owner: ["مالك", PERMS.map((p) => p[0])], editor: ["أسعار وضرايب", ["fares", "iata"]], viewer: ["قراءة بس", []] };
const permsOf = (u) => { if (!u) return {}; const o = {};
  if (u.role === "owner") PERMS.forEach((p) => { o[p[0]] = true; });
  else if (u.role === "editor" && !u.perm) PRESETS.editor[1].forEach((k) => { o[k] = true; });
  else Object.keys(u.perm || {}).forEach((k) => { if (u.perm[k] === true) o[k] = true; });
  return o; };
const presetOf = (u) => { if (u.role === "owner") return "owner"; const p = permsOf(u);
  for (const k of ["editor", "viewer"]) { const want = PRESETS[k][1]; if (PERMS.every(([x]) => !!p[x] === want.includes(x))) return k; } return "custom"; };
const docPerm = (name) => (name === "log" || name === "notes" || name === "lastexp" ? "*" : (PERMS.find((p) => p[2].some((d) => (d.endsWith("-") ? name.startsWith(d) : name === d))) || [])[0]);
// a login without "@" is a username: Firebase needs an email, so it becomes name@tarco.app
const toEmail = (v) => { v = String(v || "").trim().toLowerCase(); return v.includes("@") ? v : v + "@tarco.app"; };
const isUsername = (em) => /@tarco\.app$/i.test(em || "");
const ready = firebaseConfig && firebaseConfig.apiKey && firebaseConfig.databaseURL;

function showLogin(msg, kind) { $("fbLogin").hidden = false; $("fbMsg").textContent = msg || ""; $("fbMsg").className = "fb-msg " + (kind || ""); }
if (!ready) {
  const miss = !firebaseConfig || !firebaseConfig.apiKey ? "apiKey" : "databaseURL";
  $("fbForm").hidden = true; $("fbNote").hidden = false;
  $("fbNote").innerHTML = `<b>ملف firebase-config.js ناقص: ${miss}</b><br>` + (miss === "databaseURL"
    ? "افتح Firebase Console ← Realtime Database ← Data، وانسخ الرابط الفوق الجدول (بيبدأ بـ https:// وبينتهي بـ firebasedatabase.app أو firebaseio.com)، وحطّو في databaseURL."
    : "افتح Firebase Console ← Project settings ← Your apps ← Web، وانسخ قيم firebaseConfig.");
}
else {
  const app = initializeApp(firebaseConfig); const auth = getAuth(app); const rtdb = getDatabase(app);
  let me = null; let role = null; let perm = {}; let myUid = null; const known = {};
  const can = (name) => { const k = docPerm(name); return k === "*" ? true : !!(k && perm[k]); }; // the log: anyone signed in (exports are logged too)

  const blockMsg = "ما عندك صلاحية تعدّل القسم ده";
  const base = {}; // what each section looked like when I loaded or last saved it
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);
  // three-way merge: my change wins where only I changed, theirs where only they changed; both changed the same part = clash
  function merge3(b, m, t, depth, at, clash) {
    if (same(m, t)) return m; if (same(m, b)) return t; if (same(t, b)) return m;
    if (depth > 0 && isObj(m) && isObj(t) && (b === null || b === undefined || isObj(b))) {
      const out = {}; const keys = new Set([...Object.keys(m), ...Object.keys(t), ...Object.keys(b || {})]);
      for (const k of keys) { const v = merge3((b || {})[k], m[k], t[k], depth - 1, at.concat(k), clash); if (v !== undefined) out[k] = v; }
      return out;
    }
    clash.push(at); return m;
  }
  // show the other person's changes here too, without replacing the objects the page is holding
  function adoptMerged(name, merged) {
    try {
      const S = window.__S && window.__S(); if (!S || !S.data) return;
      const fill = (obj, src) => { if (!obj || !src) return; Object.keys(obj).forEach((k) => { if (!(k in src)) delete obj[k]; }); Object.assign(obj, src); };
      if (name === "fares") fill(S.data.fares, merged.routes);
      else if (name === "iata") fill(S.data.iata, merged.legs);
      else if (name === "flights") fill(S.data.flights, merged.map);
      else if (name === "settings") fill(S.data.settings, merged);
      else if (name === "roe") fill(S.data.roe, merged.rates);
    } catch (e) { console.warn("merge adopt failed", e); }
  }
  const dbShim = {
    doc(path) {
      const r = ref(rtdb, path);
      return {
        async get() {
          const s = await get(r); const v = s.exists() ? s.val() : null;
          known[path] = v ? v.t : null; base[path] = v && v.json ? JSON.parse(v.json) : null;
          return { exists: !!(v && v.json), data: () => JSON.parse(v.json) };
        },
        async set(value) {
          const name = path.split("/")[1];
          if (!can(name)) throw { code: blockMsg };
          const cur = (await get(r)).val();
          if (name === "log" && cur && cur.json) { // two people can save at once: keep both sides of the log
            const mine = value.entries || []; const theirs = JSON.parse(cur.json).entries || []; const seen = new Set();
            value = { entries: [...mine, ...theirs].filter((e) => { const k = e.t + "|" + e.doc + "|" + (e.by || ""); if (seen.has(k)) return false; seen.add(k); return true; }).sort((a, b) => b.t - a.t).slice(0, 250) };
            if (window.__S()) window.__S().log = value.entries;
          } else if (cur && known[path] !== undefined && cur.t !== known[path]) {
            // someone saved this section after I opened it: keep both sides when we touched different parts
            const theirs = cur.json ? JSON.parse(cur.json) : null; const clash = [];
            const merged = base[path] === undefined ? null : merge3(base[path], value, theirs, 2, [], clash);
            if (merged === null || clash.length) {
              const what = clash.map((x) => x.filter((k) => k !== "routes" && k !== "legs" && k !== "map" && k !== "rows").join(" ")).filter(Boolean).slice(0, 6).join("، ");
              throw { code: `${cur.by || "زول تاني"} عدّل نفس الحاجة البتعدّل فيها${what ? " (" + what + ")" : ""} بعد ما فتحت الصفحة. اعمل Refresh وجرّب تاني` };
            }
            value = merged; adoptMerged(name, merged);
          }
          const t = Date.now(); await set(r, { json: JSON.stringify(value), t, by: me }); known[path] = t; base[path] = JSON.parse(JSON.stringify(value));
          if ((name === "fares" || name === "settings") && perm.fares) schedulePublic();
        },
      };
    },
  };
  // ---------- public USD board for colleagues (read by the separate fares site) ----------
  let pubTimer = null;
  const schedulePublic = () => { clearTimeout(pubTimer); pubTimer = setTimeout(publishPublic, 800); };
  // a fare "changes" when its USD price or baggage changes; a new ROE alone only refreshes the local-currency columns
  const core = (rows) => JSON.stringify((rows || []).map((y) => [y.c, y.u, y.pc, y.kg]));
  async function publishPublic() {
    try {
      const S = window.__S && window.__S(); const d = S && S.data; if (!d || !d.fares) return;
      const hid = new Set(Array.isArray((d.settings || {}).hiddenRoutes) ? d.settings.hiddenRoutes : []);
      const pr = ref(rtdb, "public/fares"); const pv = (await get(pr)).val(); const prev = pv && pv.json ? JSON.parse(pv.json) : null;
      const pm = {}; ((prev && prev.routes) || []).forEach((x) => { pm[x.r] = x; });
      const now = Date.now();
      const routes = allRoutes().filter((r) => !hid.has(r)).map((r) => {
        const rows = ((d.fares[r] || {}).rows || []).filter((x) => x && String(x.cls || "").trim() && x.USD !== null && x.USD !== "" && !isNaN(Number(x.USD)))
          .map((x) => { const u = Number(x.USD); let calc = null; const v = {};
            CURRENCIES.filter((c) => c !== "USD").forEach((c) => { let n = x[c] !== null && x[c] !== "" && !isNaN(Number(x[c])) ? Number(x[c]) : null;
              if (n === null) { try { calc = calc || fromUSD(u, r); n = calc[c] ?? null; } catch (e) {} }
              if (n !== null && isFinite(n)) v[c] = Math.round(n * 1000) / 1000; });
            return { c: String(x.cls).trim().toUpperCase(), u, pc: x.pc ?? null, kg: x.kg ?? null, v }; });
        if (!rows.length) return null;
        const p = pm[r]; const same = p && core(p.rows) === core(rows);
        return { r, g: routeGroup(r), via: viaOf(r) || "", rows, t: same ? p.t : (prev ? now : 0) };
      }).filter(Boolean);
      if (prev && JSON.stringify(prev.routes) === JSON.stringify(routes)) return;
      // change feed: what each route looked like before and after (for the "since your last visit" banner)
      const changes = ((prev && prev.changes) || []).filter((c) => now - c.t < 30 * 864e5);
      if (prev) {
        const nm = {}; routes.forEach((x) => { nm[x.r] = x; });
        routes.forEach((x) => { const p = pm[x.r]; if (!p || core(p.rows) !== core(x.rows)) changes.unshift({ t: now, r: x.r, g: x.g, f: p ? p.rows : null, n: x.rows, ...(me ? { by: me } : {}) }); });
        Object.keys(pm).forEach((r) => { if (!nm[r]) changes.unshift({ t: now, r, g: pm[r].g, f: pm[r].rows, n: null, ...(me ? { by: me } : {}) }); });
      }
      await set(pr, { json: JSON.stringify({ t: now, routes, changes: changes.slice(0, 200) }), t: now, by: me });
    } catch (e) { console.warn("public board publish failed", e); }
  }

  const dl = { async save({ filename, data }) { const a = document.createElement("a"); a.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([data])); a.download = filename; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); } };

  $("fbForm").addEventListener("submit", async (e) => { e.preventDefault(); $("fbBtn").disabled = true; showLogin("بيدخل…");
    try { await signInWithEmailAndPassword(auth, toEmail($("fbEmail").value), $("fbPass").value); }
    catch (er) { showLogin("اسم المستخدم أو كلمة السر غلط.", "bad"); } finally { $("fbBtn").disabled = false; } });
  $("fbReset").addEventListener("click", async () => { const em = $("fbEmail").value.trim(); if (!em) { showLogin("اكتب الإيميل أول.", "bad"); return; }
    if (!em.includes("@")) { showLogin("اسم المستخدم ما عندو إيميل: كلّم المالك يغيّر ليك كلمة السر.", "bad"); return; }
    try { await sendPasswordResetEmail(auth, em); showLogin("اترسل ليك إيميل لتغيير كلمة السر.", "good"); } catch (er) { showLogin("ما قدرت أرسل الإيميل.", "bad"); } });
  $("fbOut").addEventListener("click", () => signOut(auth).then(() => location.reload()));

  // ---------- users panel (owner, or anyone given the "users" permission) ----------
  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  let users = {}; let secAuth = null;
  const permBoxes = (p, dis) => PERMS.map(([k, l]) => `<label class="uk"><input type="checkbox" data-k="${k}" ${p[k] ? "checked" : ""} ${dis ? "disabled" : ""}>${l}</label>`).join("");
  const presetSel = (v, dis) => `<select class="u-pre" ${dis ? "disabled" : ""}>${Object.entries(PRESETS).map(([k, [l]]) => `<option value="${k}" ${v === k ? "selected" : ""}>${l}</option>`).join("")}<option value="custom" ${v === "custom" ? "selected" : ""}>صلاحيات خاصة</option></select>`;
  const uMsg = (t, k) => { $("fuMsg").textContent = t || ""; $("fuMsg").className = "fb-msg " + (k || ""); };
  let fuHist = null; let fuLogins = {};
  const sortedUsers = () => Object.entries(users).sort((a, b) => (a[1].role === "owner" ? 0 : 1) - (b[1].role === "owner" ? 0 : 1) || String(a[1].name).localeCompare(String(b[1].name)));
  async function loadUsers(quiet) {
    if (!quiet) $("fuList").innerHTML = '<p class="muted">بيحمّل…</p>';
    try { fuLogins = (await get(ref(rtdb, "logins"))).val() || {}; } catch (e) { fuLogins = {}; }
    try { users = (await get(ref(rtdb, "users"))).val() || {}; } catch (e) { $("fuList").innerHTML = '<p class="fb-msg bad">ما قدرت أقرا المستخدمين. اتأكد إنك نزّلت الـ Rules الجديدة.</p>'; return; }
    renderUsers(sortedUsers());
  }
  const ini = (n) => esc(String(n || "?").trim().charAt(0).toUpperCase());
  const PRE_CLS = { owner: "own", editor: "edt", viewer: "vw", custom: "cus" };
  function userBits(uid, u) {
    const self = uid === myUid; const lock = self || (role !== "owner" && u.role === "owner"); const p = permsOf(u); const login = u.login || "";
    const shown = isUsername(login) ? login.replace(/@tarco\.app$/i, "") : login || "—"; const pre = presetOf(u);
    const name = lock && !self ? `<b class="fu-nm">${esc(u.name || "—")}</b>` : `<input class="fu-name" value="${esc(u.name || "")}">`;
    const acts = (self && role === "owner" ? '<button class="fu-save" type="button" disabled>احفظ</button>' : lock ? "" :
      `<button class="fu-save" type="button" disabled>احفظ</button>${login && !isUsername(login) ? '<button class="fu-reset" type="button" title="رابط تغيير كلمة السر بالإيميل">🔑</button>' : ""}<button class="fu-del" type="button" title="شيل الصلاحية">✕</button>`);
    return { self, lock, p, shown, pre, name, acts, dis: lock || u.role === "owner" };
  }
  const _sw = (k, l, on, dis) => `<label class="fu-sw"><span>${l}</span><input type="checkbox" data-k="${k}" ${on ? "checked" : ""} ${dis ? "disabled" : ""}><i></i></label>`;
  function renderUsers(rows) {
    {
      $("fuList").innerHTML = `<table class="fu-tbl"><thead><tr><th class="l">المستخدم</th><th class="l">الصلاحية</th>${PERMS.map(([, l]) => `<th>${l}</th>`).join("")}<th></th></tr></thead><tbody>` +
        rows.map(([uid, u]) => { const b = userBits(uid, u);
          return `<tr class="fu-row" data-uid="${uid}"><td class="l"><div class="fu-who"><span class="fu-av ${PRE_CLS[b.pre]}${b.self || role === "owner" ? " av-edit" : ""}" ${b.self || role === "owner" ? `data-avuid="${uid}" data-avname="${esc(u.name || "")}" title="تغيير الصورة" role="button" tabindex="0"` : ""}>${window.avFace(u.name, uid)}</span><div>${b.name}${b.self ? '<span class="fu-me">أنت</span>' : ""}<small dir="ltr">${esc(b.shown)}</small>${role === "owner" ? `<span class="fu-g" role="group" aria-label="النوع"><button type="button" data-g="m" class="${u.g !== "f" ? "on" : ""}">ذكر</button><button type="button" data-g="f" class="${u.g === "f" ? "on" : ""}">أنثى</button></span>` : ""}<span class="fu-stl"><span class="fu-st" data-st="${uid}">${statusHtml(uid)}</span><button class="fu-hist${fuHist === uid ? " on" : ""}" type="button">${fuHist === uid ? "إخفاء السجل" : "سجل الدخول"}</button></span></div></div></td>
            <td class="l">${presetSel(b.pre, b.lock)}</td>${PERMS.map(([k]) => `<td class="fu-perms"><label class="fu-ck"><input type="checkbox" data-k="${k}" ${b.p[k] ? "checked" : ""} ${b.dis ? "disabled" : ""}><i></i></label></td>`).join("")}<td><div class="fu-act">${b.acts}</div></td></tr>${fuHist === uid ? histRow(uid, u) : ""}`; }).join("") + "</tbody></table>";
    }
  }
  function statusHtml(uid) {
    if (isOnline(uid)) return `<i class="fo-dot on"></i>متصل الآن`;
    const p = presence[uid]; const last = (p && p.last) || ((fuLogins[uid] || [])[0] || {}).t;
    return last ? `<i class="fo-dot"></i>آخر ظهور: ${agoAr(last)}` : `<i class="fo-dot"></i>لم يدخل بعد`;
  }
  function histRow(uid, u) {
    const list = fuLogins[uid] || []; const conns = Object.values((presence[uid] || {}).conns || {});
    return `<tr class="fu-hrow"><td colspan="${PERMS.length + 3}"><div class="fu-hbox"><b>سجل دخول ${esc(u.name || "")}</b>${conns.length ? `<span class="fu-hnow"><i class="fo-dot on"></i>مفتوح الآن على: ${esc([...new Set(conns.map((c) => c.dev))].join("، "))}</span>` : ""}
      ${list.length ? `<div class="fu-hlist">${list.map((x) => `<span><b>${agoAr(x.t)}</b> <small>${esc(x.dev || "")}</small></span>`).join("")}</div>` : `<p class="muted">لا يوجد دخول مسجّل بعد.</p>`}</div></td></tr>`;
  }
  const updateStatuses = () => document.querySelectorAll(".fu-st[data-st]").forEach((el) => { el.innerHTML = statusHtml(el.dataset.st); });
  const rowPerm = (row) => { const o = {}; row.querySelectorAll(".fu-perms input").forEach((c) => { if (c.checked) o[c.dataset.k] = true; }); return o; };
  const applyPreset = (row, k) => { if (!PRESETS[k]) return; const want = PRESETS[k][1]; row.querySelectorAll(".fu-perms input").forEach((c) => { c.checked = want.includes(c.dataset.k); c.disabled = k === "owner"; }); };
  $("fbUsersBtn").addEventListener("click", () => { $("fbUsers").hidden = false; uMsg(""); loadUsers(); });
  $("fuClose").addEventListener("click", () => { $("fbUsers").hidden = true; });
  $("fuNew").addEventListener("click", () => { const f = $("fuAddForm"); f.hidden = !f.hidden; $("fuNew").classList.toggle("on", !f.hidden); if (!f.hidden) $("fuName").focus(); });
  $("fbUsers").addEventListener("change", (e) => {
    const row = e.target.closest(".fu-row, .fu-add"); if (!row) return;
    if (e.target.classList.contains("u-pre")) applyPreset(row, e.target.value);
    else if (e.target.dataset.k) { const p = rowPerm(row); const m = Object.keys(PRESETS).find((k) => k !== "owner" && PERMS.every(([x]) => !!p[x] === PRESETS[k][1].includes(x))); row.querySelector(".u-pre").value = m || "custom"; }
    const sv = row.querySelector(".fu-save"); if (sv) sv.disabled = false;
  });
  $("fbUsers").addEventListener("input", (e) => { if (!e.target.classList.contains("fu-name")) return; const sv = e.target.closest(".fu-row").querySelector(".fu-save"); if (sv) sv.disabled = false; });
  $("fuList").addEventListener("click", async (e) => {
    const gb = e.target.closest(".fu-g [data-g]"); if (gb) { const uid = gb.closest(".fu-row").dataset.uid; const g = gb.dataset.g;
      try { await set(ref(rtdb, "users/" + uid + "/g"), g === "f" ? "f" : null); users[uid] = { ...users[uid], g: g === "f" ? "f" : undefined }; if (uid === myUid) window.__S().gender = g === "f" ? "f" : null;
        gb.parentElement.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === gb)); uMsg(`${users[uid].name || ""}: ${g === "f" ? "أنثى" : "ذكر"}، اتحفظ.`, "good"); }
      catch (er) { uMsg("ما اتحفظ: " + (er.code || er), "bad"); } return; }
    const h = e.target.closest(".fu-hist"); if (h) { const uid = h.closest(".fu-row").dataset.uid; fuHist = fuHist === uid ? null : uid;
      try { fuLogins = (await get(ref(rtdb, "logins"))).val() || {}; } catch (er) {} renderUsers(sortedUsers()); return; }
    const row = e.target.closest(".fu-row"); if (!row) return; const uid = row.dataset.uid; const u = users[uid];
    if (e.target.closest(".fu-save")) {
      const pre = row.querySelector(".u-pre").value; const nm = (row.querySelector(".fu-name") || {}).value; const next = { ...u, name: (nm || "").trim() || u.name, role: pre === "owner" ? "owner" : pre, perm: pre === "owner" ? null : rowPerm(row) };
      if (role !== "owner" && (pre === "owner" || next.perm.users)) { uMsg("المالك بس بيدّي صلاحية مالك أو المستخدمين.", "bad"); return; }
      try { await set(ref(rtdb, "users/" + uid), next); uMsg(`صلاحيات ${u.name} اتحفظت.`, "good"); loadUsers(); } catch (er) { uMsg("ما اتحفظت: " + (er.code || er), "bad"); }
    } else if (e.target.closest(".fu-reset")) {
      try { await sendPasswordResetEmail(auth, u.login); uMsg(`اترسل رابط تغيير كلمة السر لـ ${u.login}.`, "good"); } catch (er) { uMsg("ما قدرت أرسل الإيميل.", "bad"); }
    } else if (e.target.closest(".fu-del")) {
      const b = e.target.closest(".fu-del");
      if (!b.classList.contains("armed")) { b.classList.add("armed"); b.textContent = "متأكد؟"; setTimeout(() => { b.classList.remove("armed"); b.textContent = "✕"; }, 4000); return; }
      try { await remove(ref(rtdb, "users/" + uid)); uMsg(`${u.name} ما بقدر يدخل تاني.`, "good"); loadUsers(); } catch (er) { uMsg("ما اتشال: " + (er.code || er), "bad"); }
    }
  });
  $("fuAddForm").addEventListener("submit", async (e) => {
    e.preventDefault(); const f = $("fuAddForm"); const name = $("fuName").value.trim(); const raw = $("fuLogin").value.trim(); const pass = $("fuPass").value;
    if (!name || !raw) { uMsg("اكتب الاسم واسم المستخدم أو الإيميل.", "bad"); return; }
    if (!raw.includes("@") && !/^[a-z0-9._-]{3,}$/i.test(raw)) { uMsg("اسم المستخدم: حروف إنجليزي وأرقام بس (3 أو أكتر)، بدون مسافات.", "bad"); return; }
    if (pass.length < 6) { uMsg("كلمة السر لازم 6 حروف أو أكتر.", "bad"); return; }
    const pre = f.querySelector(".u-pre").value; const p = rowPerm(f);
    if (role !== "owner" && (pre === "owner" || p.users)) { uMsg("المالك بس بيدّي صلاحية مالك أو المستخدمين.", "bad"); return; }
    const email = toEmail(raw); $("fuAdd").disabled = true; uMsg("بيعمل الحساب…");
    try {
      // a second Firebase app makes the new account without signing me out of mine
      if (!secAuth) secAuth = getAuth(initializeApp(firebaseConfig, "users-admin"));
      const cred = await createUserWithEmailAndPassword(secAuth, email, pass); const uid = cred.user.uid; await signOut(secAuth);
      await set(ref(rtdb, "users/" + uid), { name, login: email, role: pre === "owner" ? "owner" : pre, perm: pre === "owner" ? null : p });
      uMsg(`${name} اتضاف. يدخل بـ ${raw.includes("@") ? email : raw} وكلمة السر الكتبتها.`, "good"); f.reset(); applyPreset(f, "editor"); f.querySelector(".u-pre").value = "editor"; loadUsers();
    } catch (er) {
      const c = er.code || "";
      uMsg(c === "auth/email-already-in-use" ? "الاسم ده أو الإيميل مستخدم قبل كدا." : c === "auth/invalid-email" ? "الإيميل ما صاح." : c === "auth/operation-not-allowed" ? "فعّل Email/Password في Firebase Authentication." : "ما اتعمل: " + (c || er), "bad");
    } finally { $("fuAdd").disabled = false; }
  });

  // ---------- who is online, and each person's sign-in history ----------
  let presence = {}; let presStarted = false;
  const devOf = () => { const ua = navigator.userAgent; const mob = /Mobi|Android|iPhone|iPad/i.test(ua);
    const os = /Windows/i.test(ua) ? "Windows" : /Android/i.test(ua) ? "Android" : /iPhone|iPad/i.test(ua) ? "iPhone" : /Mac/i.test(ua) ? "Mac" : "Linux";
    const br = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
    return { mob, txt: `${mob ? "📱" : "💻"} ${os} · ${br}` }; };
  const agoAr = (t) => { if (!t) return "—"; const m = Math.round((Date.now() - t) / 60000); const d = new Date(t);
    const hm = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }); const today = new Date(); const yd = new Date(Date.now() - 864e5);
    if (m < 1) return "الآن"; if (m < 60) return `قبل ${m} دقيقة`;
    if (d.toDateString() === today.toDateString()) return `اليوم ${hm}`; if (d.toDateString() === yd.toDateString()) return `أمس ${hm}`;
    return `<bdi dir="ltr">${d.toLocaleDateString("en-GB")} ${hm}</bdi>`; };
  const isOnline = (uid) => { const p = presence[uid]; return !!(p && p.conns && Object.keys(p.conns).length); };
  async function startPresence(user) {
    if (presStarted) return; presStarted = true; const dev = devOf();
    // one sign-in line per page open (kept to the last 30)
    try { const lr = ref(rtdb, "logins/" + user.uid); const old = (await get(lr)).val(); const list = Array.isArray(old) ? old : [];
      await set(lr, [{ t: Date.now(), dev: dev.txt }, ...list].slice(0, 30)); } catch (e) { console.warn("login log", e); }
    const mine = ref(rtdb, "presence/" + user.uid);
    onValue(ref(rtdb, ".info/connected"), async (snap) => {
      if (snap.val() !== true) return;
      try { const c = push(ref(rtdb, "presence/" + user.uid + "/conns"));
        await onDisconnect(c).remove(); await onDisconnect(ref(rtdb, "presence/" + user.uid + "/last")).set(serverTimestamp());
        await set(c, { t: serverTimestamp(), dev: dev.txt }); await set(ref(rtdb, "presence/" + user.uid + "/name"), me); } catch (e) { console.warn("presence", e); }
    });
    onValue(ref(rtdb, "presence"), (snap) => { presence = snap.val() || {}; renderOnline(); updateStatuses(); }, () => {});
  }
  function renderOnline() {
    let box = $("fbOnline");
    if (!box) { const anchor = document.getElementById("ntBtn") || document.getElementById("bellBtn"); if (!anchor) return;
      box = document.createElement("div"); box.id = "fbOnline"; anchor.parentElement.insertBefore(box, anchor); }
    const others = Object.entries(presence).filter(([uid]) => uid !== myUid && isOnline(uid));
    box.innerHTML = others.map(([uid, p]) => { const n = String(p.name || "?"); const devs = Object.values(p.conns || {}).map((c) => c.dev).filter(Boolean);
      return `<span class="fo-av" title="${esc(n)} · متصل الآن${devs.length ? "\n" + esc([...new Set(devs)].join("\n")) : ""}">${window.avFace(n, uid)}</span>`; }).join("");
    box.hidden = !others.length;
  }

  // ---- profile pictures ----
  let avOn = false;
  function avMe() {
    let b = $("fbMeAv"); if (!b) { b = document.createElement("span"); b.id = "fbMeAv"; b.className = "fu-av av-edit"; b.setAttribute("role", "button"); b.tabIndex = 0; b.title = "صورتك الشخصية: اضغط لتغييرها"; $("fbBar").insertBefore(b, $("fbUser")); }
    b.dataset.avuid = myUid; b.dataset.avname = me; b.innerHTML = window.avFace(me, myUid);
  }
  function avListen() {
    if (avOn) return; avOn = true;
    onValue(ref(rtdb, "avatars"), (snap) => {
      const v = snap.val() || {}; AV.byUid = {}; AV.byName = {};
      Object.entries(v).forEach(([uid, a]) => { if (a && a.p) { AV.byUid[uid] = a.p; if (a.n) AV.byName[avKey(a.n)] = a.p; } });
      avMe(); renderOnline(); try { if (!$("fbUsers").hidden) renderUsers(sortedUsers()); } catch (e) {}
      try { bellRender(); } catch (e) {} try { notesBar(); } catch (e) {} try { if (typeof ntPanelRender === "function") ntPanelRender(); } catch (e) {}
    }, () => {});
  }
  let avTarget = null, avData = "";
  function avBox() {
    let bx = $("avBox"); if (bx) return bx;
    bx = document.createElement("div"); bx.id = "avBox"; bx.hidden = true;
    bx.innerHTML = `<div class="av-pop"><div class="av-h"><b id="avTitle">الصورة الشخصية</b><button type="button" id="avX" aria-label="إغلاق">✕</button></div>
      <div class="av-body"><div class="av-prev" id="avPrev"></div><p class="av-note" id="avNote">اختر صورة واضحة للوجه، وستُقصّ دائرية من المنتصف تلقائيًا.</p>
      <div class="av-row"><button type="button" class="btn" id="avPick">📷 اختيار صورة</button><button type="button" class="btn ghost av-del" id="avDel">إزالة الصورة</button></div>
      <input type="file" id="avFile" accept="image/*" hidden><p class="av-msg" id="avMsg"></p></div>
      <div class="av-acts"><button type="button" class="btn ghost" id="avNo">إلغاء</button><button type="button" class="btn gold" id="avSave" disabled>حفظ</button></div></div>`;
    document.body.appendChild(bx);
    const close = () => { bx.hidden = true; avData = ""; };
    $("avX").onclick = close; $("avNo").onclick = close; bx.addEventListener("click", (e) => { if (e.target === bx) close(); });
    $("avPick").onclick = () => $("avFile").click();
    $("avFile").onchange = async (e) => { const f = e.target.files[0]; e.target.value = ""; if (!f) return;
      try {
        const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(f); });
        const S = 192, c = document.createElement("canvas"); c.width = c.height = S; const g = c.getContext("2d");
        const m = Math.min(img.naturalWidth, img.naturalHeight); const sx = (img.naturalWidth - m) / 2, sy = Math.max(0, (img.naturalHeight - m) / 2 - (img.naturalHeight > img.naturalWidth ? m * 0.12 : 0));
        g.fillStyle = "#fff"; g.fillRect(0, 0, S, S); g.imageSmoothingQuality = "high"; g.drawImage(img, sx, sy, m, m, 0, 0, S, S);
        avData = c.toDataURL("image/jpeg", 0.82); $("avPrev").innerHTML = `<img src="${avData}" alt="">`; $("avSave").disabled = false; $("avMsg").textContent = "";
      } catch (er) { $("avMsg").textContent = "تعذّرت قراءة الصورة. جرّب صورة أخرى (JPG أو PNG)."; }
    };
    $("avSave").onclick = async () => { if (!avData || !avTarget) return; $("avSave").disabled = true;
      try { await set(ref(rtdb, "avatars/" + avTarget.uid), { p: avData, n: avTarget.name, t: Date.now() }); close(); }
      catch (er) { $("avMsg").textContent = "تعذّر الحفظ (" + (er.code || er) + "). تأكّد من تحديث قواعد Firebase."; $("avSave").disabled = false; } };
    $("avDel").onclick = async () => { if (!avTarget) return;
      try { await remove(ref(rtdb, "avatars/" + avTarget.uid)); close(); } catch (er) { $("avMsg").textContent = "تعذّرت الإزالة (" + (er.code || er) + ")."; } };
    return bx;
  }
  function avOpen(uid, name) {
    if (!(uid === myUid || role === "owner")) return;
    avTarget = { uid, name: name || "" }; const bx = avBox(); avData = "";
    $("avTitle").textContent = uid === myUid ? "صورتك الشخصية" : "صورة " + (name || "المستخدم");
    const cur = AV.byUid[uid]; $("avPrev").innerHTML = cur ? `<img src="${cur}" alt="">` : `<span>${avEsc(String(name || "?").trim().charAt(0).toUpperCase())}</span>`;
    $("avDel").hidden = !cur; $("avSave").disabled = true; $("avMsg").textContent = ""; bx.hidden = false;
  }
  document.addEventListener("click", (e) => { const t = e.target.closest(".av-edit[data-avuid]"); if (t) { e.preventDefault(); e.stopPropagation(); avOpen(t.dataset.avuid, t.dataset.avname); } }, true);

  let started = false;
  onAuthStateChanged(auth, async (user) => {
    if (!user) { showLogin(""); return; }
    let u = null;
    try {
      u = (await get(ref(rtdb, "users/" + user.uid))).val();
      if (!u || !u.role) { showLogin(`الحساب ده (${user.email}) ما عندو صلاحية. المالك لازم يضيفو من قسم المستخدمين.`, "bad"); await signOut(auth); return; }
      role = u.role; me = u.name || user.email; perm = permsOf(u); myUid = user.uid;
      if (role === "owner" && !u.login) set(ref(rtdb, "users/" + user.uid + "/login"), user.email).catch(() => {});
    } catch (er) { showLogin("ما قدرت أقرا الصلاحيات (" + (er.code || er) + ").", "bad"); return; }
    $("fbLogin").hidden = true; document.body.dataset.role = role;
    PERMS.forEach(([k]) => document.body.classList.toggle("no-" + k, !perm[k]));
    const pre = presetOf(u); $("fbUser").textContent = me + " · " + (PRESETS[pre] ? PRESETS[pre][0] : "صلاحيات خاصة"); $("fbBar").hidden = false;
    avMe(); avListen();
    $("fbUsersBtn").hidden = !perm.users;
    if (started) return; started = true;
    window.claude = { use: async (n) => (n === "db" ? dbShim : n === "downloads" ? dl : null) };
    window.__S().gender = u.g || null; window.__S().me = me; window.__S().role = role;
    await window.__appInit();
    if (perm.fares) publishPublic();
    if (!perm.settings) document.querySelectorAll("#h_roeOut, #h_roeIn, #e_sdgRate").forEach((x) => { x.readOnly = true; x.title = "المالك بس بيغيّر الريت"; });
    // changes made by other people since my last visit
    const key = "fb_seen_" + user.uid; const seen = Number(localStorage.getItem(key) || 0);
    const news = (window.__S().log || []).filter((e) => e.by && e.by !== me && e.t > seen);
    if (false && news.length) { const who = [...new Set(news.map((e) => e.by))].join("، ");
      $("fbNews").innerHTML = `<b>${news.length}</b> تعديل جديد من ${who} من آخر مرة فتحت فيها. <a href="#log">افتح سجل التعديلات</a>`; $("fbNews").hidden = false; }
    const markSeen = () => { if (location.hash === "#log") { localStorage.setItem(key, String(Date.now())); $("fbNews").hidden = true; } };
    window.addEventListener("hashchange", markSeen); markSeen();
    startPresence(user);
  });
}
