/* Vorrat – Haushalts-App
 * Läuft komplett im Browser. Daten liegen in Supabase (Zugriff nur für Mitglieder
 * des jeweiligen Haushalts, geprüft auf dem Server) und zusätzlich lokal auf dem
 * Gerät, damit die App offline funktioniert. Keine fremden Bibliotheken.
 */
'use strict';
{
const SB_URL = 'https://onbfcwljjyyjawupaimq.supabase.co';
const SB_KEY = 'sb_publishable_cpXCf7rF2vlZWGccB6jXwA_i2XQWTqk'; // öffentlicher Schlüssel, darf im Code stehen
const APP_URL = location.origin + location.pathname.replace(/[^/]*$/, '');
const UNDO_MS = 6000;

const AREAS = [
  {id:'fridge', name:'Kühlschrank'},
  {id:'freezer', name:'Tiefkühler'},
  {id:'pantry', name:'Vorratsschrank'}
];
const FIXED_CATS = ['Gemüse','Obst','Milchprodukte','Eier','Aufschnitt (Wurst, Käse)','Süßer Aufschnitt','Fleisch und Fisch','Brot und Backwaren','Nudeln, Reis und Getreide','Konserven','Tiefkühlkost','Getränke','Sonstiges'];
const UNITS = ['Stück','Packung','g','kg','ml','l'];
const UNIT_GROUP = {g:'w', kg:'w', ml:'v', l:'v'};
const FACTOR = {g:1, kg:1000, ml:1, l:1000};

/* ---------- Hilfsfunktionen ---------- */
function h(tag, attrs, ...kids){
  const el = document.createElement(tag);
  if (attrs) for (const k in attrs){
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (['value','checked','selected','disabled'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)){
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const uid = () => (crypto.randomUUID ? crypto.randomUUID() :
  ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)));
const today = () => { const d = new Date(); d.setHours(0,0,0,0); return d; };
const pad = n => String(n).padStart(2,'0');
const iso = d => d.getFullYear() + '-' + pad(d.getMonth()+1) + '-' + pad(d.getDate());
const parse = s => { const [y,m,d] = s.split('-').map(Number); return new Date(y, m-1, d); };
const addDays = (d,n) => { const x = new Date(d); x.setDate(x.getDate()+n); return x; };
const daysBetween = (a,b) => Math.round((b - a) / 86400000);
const fmt = s => s ? parse(s).toLocaleDateString('de-DE',{day:'2-digit',month:'2-digit',year:'numeric'}) : '';
const fmtShort = d => pad(d.getDate()) + '.' + pad(d.getMonth()+1) + '.';
const fmtNum = n => Number(n).toLocaleString('de-DE',{maximumFractionDigits:2});
const num = s => { const n = parseFloat(String(s).replace(',','.')); return isFinite(n) ? n : NaN; };
const round = n => Math.round(n*1000)/1000;
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
const store = {
  get(k){ try { const s = localStorage.getItem(k); return s ? JSON.parse(s) : null; } catch(e){ return null; } },
  set(k, v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch(e){} },
  del(k){ try { localStorage.removeItem(k); } catch(e){} }
};

/* ---------- Anmeldung (Supabase Auth) ---------- */
let session = store.get('vorrat-session');

function authError(j, status){
  const code = j && (j.error_code || j.code || j.error);
  const map = {
    invalid_credentials:'E-Mail oder Passwort ist falsch.',
    invalid_grant:'E-Mail oder Passwort ist falsch.',
    email_not_confirmed:'Bitte bestätige zuerst deine E-Mail-Adresse über den Link in der Mail.',
    user_already_exists:'Für diese E-Mail gibt es schon ein Konto. Melde dich an.',
    email_exists:'Für diese E-Mail gibt es schon ein Konto. Melde dich an.',
    weak_password:'Das Passwort ist zu schwach. Nimm mindestens 12 Zeichen.',
    over_email_send_rate_limit:'Zu viele E-Mails in kurzer Zeit. Bitte warte ein paar Minuten.',
    over_request_rate_limit:'Zu viele Versuche. Bitte warte ein paar Minuten.',
    validation_failed:'Bitte prüfe deine Eingaben.',
    same_password:'Das neue Passwort muss sich vom alten unterscheiden.',
    reauthentication_needed:'Bitte melde dich neu an und versuche es dann noch einmal.'
  };
  return map[code] || (j && (j.msg || j.error_description || j.message)) || ('Fehler ' + status);
}
async function authCall(method, path, body, token){
  const headers = {apikey:SB_KEY, 'Content-Type':'application/json'};
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(SB_URL + '/auth/v1/' + path, {method, headers, body: body ? JSON.stringify(body) : undefined});
  const j = await r.json().catch(() => ({}));
  if (!r.ok){ const e = new Error(authError(j, r.status)); e.status = r.status; e.server = true; throw e; }
  return j;
}
function setSession(j){
  session = {
    access_token: j.access_token,
    refresh_token: j.refresh_token,
    expires_at: j.expires_at ? j.expires_at * 1000 : Date.now() + (Number(j.expires_in) || 3600) * 1000,
    user: {id: j.user.id, email: j.user.email}
  };
  store.set('vorrat-session', session);
}
let refreshing = null;
async function ensureToken(force){
  if (!session) throw Object.assign(new Error('Nicht angemeldet'), {status:401, server:true});
  if (!force && session.expires_at - Date.now() > 60000) return;
  if (!refreshing){
    refreshing = authCall('POST', 'token?grant_type=refresh_token', {refresh_token: session.refresh_token})
      .then(setSession)
      .catch(e => { if (e.server && e.status >= 400 && e.status < 500) { forceLogout('Deine Anmeldung ist abgelaufen. Bitte melde dich neu an.'); } throw e; })
      .finally(() => { refreshing = null; });
  }
  await refreshing;
}

/* ---------- Datenbank (Supabase REST) ---------- */
async function api(method, path, body, prefer, retried){
  await ensureToken();
  const headers = {apikey:SB_KEY, Authorization:'Bearer ' + session.access_token, 'Content-Type':'application/json'};
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(SB_URL + '/rest/v1/' + path, {method, headers, body: body !== undefined ? JSON.stringify(body) : undefined});
  if (r.status === 401 && !retried){ await ensureToken(true); return api(method, path, body, prefer, true); }
  const txt = await r.text();
  let j = null; try { j = txt ? JSON.parse(txt) : null; } catch(e){}
  if (!r.ok){ const e = new Error((j && j.message) || ('Serverfehler ' + r.status)); e.status = r.status; e.server = true; throw e; }
  return j;
}
const rpc = (fn, args) => api('POST', 'rpc/' + fn, args);
const q = s => encodeURIComponent(s);

/* ---------- Lokaler Zustand ---------- */
// L = { me, households:[{id,name,role,notify}], current, data:{[hid]:{...}}, outbox:[...] }
let L = null;
const lkey = () => 'vorrat-local-' + session.user.id;
function loadLocal(){
  L = store.get(lkey()) || {me:null, households:[], current:null, data:{}, outbox:[], lastSync:0};
  L.outbox.forEach(o => { delete o.sending; });
}
function saveL(){ if (session && L) store.set(lkey(), L); }
function emptyData(){ return {products:[], history:[], shopping:[], templates:{}, cats:[], members:[]}; }
const D = () => { if (!L.data[L.current]) L.data[L.current] = emptyData(); return L.data[L.current]; };
const curHouse = () => L.households.find(x => x.id === L.current);
const isAdmin = () => (curHouse() || {}).role === 'admin';
const remindDays = () => (L.me && L.me.remind_days != null) ? L.me.remind_days : 5;
function nameOf(userId){
  if (!userId) return 'Unbekannt';
  if (L.me && userId === L.me.id) return L.me.display_name || 'Ich';
  const m = D().members.find(x => x.user_id === userId);
  return (m && m.name) || 'Ehemaliges Mitglied';
}

/* ---------- Synchronisation ---------- */
let net = {online: navigator.onLine !== false, error:null, syncing:false};
let flushTimer = null;
function scheduleFlush(ms){ clearTimeout(flushTimer); flushTimer = setTimeout(sync, ms || 300); }

async function runOp(o){
  const P_INS = 'return=minimal,resolution=ignore-duplicates';
  switch (o.kind){
    case 'insert': return api('POST', o.table, o.row, P_INS);
    case 'upsert': return api('POST', o.table + '?on_conflict=' + o.onConflict, o.row, 'return=minimal,resolution=merge-duplicates');
    case 'patch':  return api('PATCH', o.table + '?' + matchQuery(o.match), o.fields, 'return=minimal');
    case 'delete': return api('DELETE', o.table + '?' + matchQuery(o.match), undefined, 'return=minimal');
  }
}
const matchQuery = m => Object.entries(m).map(([k,v]) => k + '=eq.' + q(v)).join('&');

async function flush(){
  while (L.outbox.length){
    const o = L.outbox[0];
    if (o.notBefore && o.notBefore > Date.now()){ scheduleFlush(o.notBefore - Date.now() + 200); return false; }
    o.sending = true;
    try {
      await runOp(o);
    } catch(e){
      o.sending = false;
      if (e.server && e.status >= 400 && e.status < 500 && ![401,408,429].includes(e.status)){
        // dauerhaft abgelehnt (z. B. Produkt inzwischen gelöscht): verwerfen
        L.outbox.splice(L.outbox.indexOf(o), 1); saveL();
        toast('Eine Änderung wurde vom Server abgelehnt: ' + e.message);
        continue;
      }
      throw e;
    }
    const i = L.outbox.indexOf(o); if (i >= 0) L.outbox.splice(i, 1);
    saveL();
  }
  return true;
}

async function loadAccount(){
  const uidMe = session.user.id;
  const [prof, mem] = await Promise.all([
    api('GET', 'profiles?select=id,display_name,remind_days,remind_freq&id=eq.' + uidMe),
    api('GET', 'household_members?select=household_id,role,notify,households(id,name)&user_id=eq.' + uidMe)
  ]);
  if (L.outbox.some(o => o.table === 'profiles' || o.table === 'households' || o.table === 'household_members')) return;
  L.me = Object.assign({email: session.user.email}, prof[0] || {id: uidMe, display_name:'Ich', remind_days:5, remind_freq:1});
  L.households = mem.filter(m => m.households).map(m => ({id:m.household_id, name:m.households.name, role:m.role, notify:m.notify}))
    .sort((a,b) => a.name.localeCompare(b.name,'de'));
  if (!L.households.some(x => x.id === L.current)) L.current = L.households.length ? L.households[0].id : null;
  for (const k of Object.keys(L.data)) if (!L.households.some(x => x.id === k)) delete L.data[k];
}

async function pullHousehold(hid){
  const since = iso(addDays(today(), -29));
  const [products, history, shopping, templates, cats, members, profiles] = await Promise.all([
    api('GET', 'products?select=*&household_id=eq.' + hid),
    api('GET', 'history?select=*&household_id=eq.' + hid + '&happened_on=gte.' + since + '&order=happened_on.desc,created_at.desc'),
    api('GET', 'shopping_items?select=*&household_id=eq.' + hid + '&order=created_at'),
    api('GET', 'templates?select=*&household_id=eq.' + hid),
    api('GET', 'custom_categories?select=name&household_id=eq.' + hid + '&order=name'),
    api('GET', 'household_members?select=user_id,role,notify,joined_at&household_id=eq.' + hid + '&order=joined_at'),
    api('GET', 'profiles?select=id,display_name')
  ]);
  if (L.outbox.length) return; // lokale Änderungen warten noch: nicht überschreiben
  const names = Object.fromEntries(profiles.map(p => [p.id, p.display_name]));
  const tpl = {};
  for (const t of templates) tpl[t.name_key] = Object.assign({}, t.data, {last: Date.parse(t.last_used) || 0});
  L.data[hid] = {
    products: products.map(p => Object.assign(p, {initial: p.initial != null ? Number(p.initial) : null, amount: p.amount != null ? Number(p.amount) : null})),
    history, shopping, templates: tpl,
    cats: cats.map(c => c.name),
    members: members.map(m => Object.assign(m, {name: names[m.user_id] || 'Mitglied'}))
  };
}

async function sync(){
  if (!session || !L || net.syncing) return;
  net.syncing = true;
  try {
    const done = await flush();
    if (done){
      await loadAccount();
      if (L.current && !L.outbox.length) await pullHousehold(L.current);
      L.lastSync = Date.now();
    }
    net.online = true; net.error = null;
  } catch(e){
    if (e.server && e.status !== 401) { net.online = true; net.error = e.message; }
    else net.online = false;
  } finally {
    net.syncing = false;
    saveL();
    const typing = document.activeElement && ['INPUT','SELECT','TEXTAREA'].includes(document.activeElement.tagName);
    if (!document.querySelector('.overlay') && !typing) render(); else renderStatusOnly();
  }
}

/* Änderung lokal ausführen und in die Warteschlange stellen; Rückgängig möglich, solange nichts gesendet wurde */
function act(msg, fn, extra){
  const hid = L.current;
  const before = JSON.stringify(D());
  const gid = uid();
  const ops = [];
  const push = o => { o.gid = gid; o.notBefore = Date.now() + UNDO_MS; ops.push(o); };
  fn(push);
  L.outbox.push(...ops);
  saveL(); render();
  scheduleFlush(UNDO_MS + 300);
  toast(msg, [{label:'Rückgängig', fn:() => {
    const mine = L.outbox.filter(o => o.gid === gid);
    if (mine.length !== ops.length || mine.some(o => o.sending)){ toast('Schon gespeichert, Rückgängig ist nicht mehr möglich'); return; }
    L.outbox = L.outbox.filter(o => o.gid !== gid);
    L.data[hid] = JSON.parse(before);
    saveL(); render();
  }}].concat(extra || []));
}
// sofort senden (für Einstellungen ohne Rückgängig)
function queue(o){ L.outbox.push(o); saveL(); scheduleFlush(200); }

/* ---------- Berechnungen ---------- */
function pct(p){
  if (p.mode === 'slider') return p.level * 10;
  if (!p.initial) return 100;
  return Math.max(0, Math.min(100, Math.round(p.amount / p.initial * 100)));
}
function fillColor(v){ return v <= 25 ? 'var(--low)' : v <= 75 ? 'var(--mid)' : 'var(--high)'; }
function expiry(p){
  let e = p.mhd ? parse(p.mhd) : null;
  if (p.opened && p.open_days){
    const o = addDays(parse(p.opened), Number(p.open_days));
    if (!e || o < e) e = o;
  }
  return e;
}
function mhdStatus(p){
  const e = expiry(p);
  if (!e) return {cls:'', text:''};
  const d = daysBetween(today(), e);
  if (d < 0) return {cls:'expired', text:'seit ' + plural(-d,'Tag','Tagen') + ' abgelaufen', d};
  if (d <= remindDays()) return {cls:'soon', text: d === 0 ? 'läuft heute ab' : 'noch ' + plural(d,'Tag','Tage'), d};
  return {cls:'', text:'noch ' + d + ' Tage', d};
}
function byExpiry(a,b){
  const ea = expiry(a), eb = expiry(b);
  if (ea && eb) return ea - eb;
  if (ea) return -1; if (eb) return 1;
  return a.name.localeCompare(b.name,'de');
}
function amountText(p){
  if (p.mode === 'slider') return 'Füllstand ' + p.level + ' von 10';
  return fmtNum(p.amount) + ' ' + p.unit + ' von ' + fmtNum(p.initial) + ' ' + p.unit;
}
function mhdText(p){
  const parts = [];
  if (p.mhd) parts.push('MHD ' + fmt(p.mhd)); else if (!p.opened) parts.push('ohne MHD');
  if (p.opened) parts.push('geöffnet ' + fmt(p.opened));
  const st = mhdStatus(p);
  if (st.text) parts.push(st.text);
  return parts.join(' · ');
}
const allCats = () => [...FIXED_CATS, ...D().cats];
const areaName = id => (AREAS.find(a => a.id === id) || {}).name || '';
const find = id => D().products.find(p => p.id === id);
const visibleHistory = () => D().history.filter(x => daysBetween(parse(x.happened_on), today()) < 30);

/* ---------- Bausteine ---------- */
function pie(v, big){
  return h('div', {class:'pie' + (big ? ' big' : ''), style:'background:conic-gradient(' + fillColor(v) + ' 0 ' + v + '%, var(--track) ' + v + '% 100%)', 'aria-label':'noch ' + v + ' Prozent'}, h('span', {}, v + ' %'));
}
function statusLine(){
  const n = L.outbox.length;
  if (!net.online) return h('div', {class:'sync off'}, 'Offline' + (n ? ' · ' + plural(n,'Änderung wartet','Änderungen warten') : ' · Daten auf diesem Gerät'));
  if (net.error) return h('div', {class:'sync err'}, 'Fehler beim Synchronisieren');
  if (n) return h('div', {class:'sync off'}, 'Wird gespeichert …');
  return h('div', {class:'sync'}, 'Synchronisiert');
}
function renderStatusOnly(){ const s = document.querySelector('.sync'); if (s) s.replaceWith(statusLine()); }
function topBar(title){
  return h('div', {},
    h('button', {class:'back', onclick:() => go('home')}, '‹ Übersicht'),
    h('div', {class:'top'}, h('div', {}, h('h1', {}, title), statusLine())));
}
function card(p){
  const st = mhdStatus(p);
  const by = p.created_by === p.updated_by || !p.updated_by ? 'eingetragen von ' + nameOf(p.created_by) : 'eingetragen von ' + nameOf(p.created_by) + ' · geändert von ' + nameOf(p.updated_by);
  return h('div', {class:'card ' + st.cls},
    h('button', {class:'card-main', onclick:() => sheetConsume(p.id)},
      pie(pct(p)),
      h('div', {class:'card-body'},
        h('div', {class:'card-title'}, p.name),
        h('div', {class:'card-sub'}, [p.brand, p.category].filter(Boolean).join(' · ')),
        h('div', {class:'card-meta'}, amountText(p)),
        h('div', {class:'card-meta ' + st.cls}, mhdText(p)),
        h('div', {class:'card-by'}, by))),
    h('button', {class:'dots', 'aria-label':'Mehr Aktionen für ' + p.name, onclick:() => sheetMenu(p.id)}, '⋯'));
}
function matchTemplates(text){
  text = text.trim().toLowerCase();
  if (!text) return [];
  return Object.values(D().templates)
    .filter(t => t.name.toLowerCase().includes(text) || (t.brand || '').toLowerCase().includes(text))
    .sort((a,b) => (b.name.toLowerCase().startsWith(text) - a.name.toLowerCase().startsWith(text)) || ((b.last || 0) - (a.last || 0)) || a.name.localeCompare(b.name,'de'))
    .slice(0, 5);
}
function tplInfo(t){
  const amount = t.mode === 'slider' ? 'Regler' : (t.initial != null ? fmtNum(t.initial) + ' ' + t.unit : '');
  return [t.brand, amount, areaName(t.area)].filter(Boolean).join(' · ');
}
function suggestFor(input, onPick){
  const box = h('div', {class:'suggest', 'aria-label':'Bekannte Produkte'});
  input.addEventListener('input', () => {
    const text = input.value.trim().toLowerCase();
    const list = matchTemplates(text).filter(t => t.name.toLowerCase() !== text);
    box.replaceChildren(...list.map(t => h('button', {type:'button', onclick:() => { box.replaceChildren(); onPick(t); }}, t.name, h('small', {}, tplInfo(t)))));
  });
  return box;
}

/* ---------- Ansichten: Anmeldung ---------- */
let authMode = 'login';
function viewAuth(){
  const wrap = h('div', {class:'auth'},
    h('h1', {}, 'Vorrat'),
    h('p', {class:'lead'}, 'Kühlschrank, Tiefkühler und Vorrat im Blick, gemeinsam mit deinem Haushalt.'));
  const seg = h('div', {class:'seg', style:'margin-bottom:16px'},
    h('button', {class: authMode === 'login' ? 'on' : '', onclick:() => { authMode = 'login'; render(); }}, 'Anmelden'),
    h('button', {class: authMode === 'signup' ? 'on' : '', onclick:() => { authMode = 'signup'; render(); }}, 'Registrieren'));
  wrap.append(seg);
  if (authMode === 'reset') return viewReset(wrap);

  const msg = h('p', {class:'err', role:'alert'});
  const email = h('input', {type:'email', id:'a-email', name:'email', autocomplete:'username', inputmode:'email', autocapitalize:'off', required:true});
  const pw = h('input', {type:'password', id:'a-pw', name:'password', autocomplete: authMode === 'signup' ? 'new-password' : 'current-password', required:true, minlength: authMode === 'signup' ? '12' : null});
  const nm = h('input', {type:'text', id:'a-name', name:'nickname', autocomplete:'nickname', maxlength:'40'});
  const btn = h('button', {class:'primary', type:'submit'}, authMode === 'signup' ? 'Konto erstellen' : 'Anmelden');
  const form = h('form', {class:'form', novalidate:true},
    authMode === 'signup' ? [h('label', {class:'lbl', for:'a-name'}, 'Dein Name (für „eingetragen von …“)'), nm] : null,
    h('label', {class:'lbl', for:'a-email'}, 'E-Mail'), email,
    h('label', {class:'lbl', for:'a-pw'}, 'Passwort'), pw,
    authMode === 'signup' ? h('p', {class:'hint'}, 'Mindestens 12 Zeichen. Am einfachsten lässt du das iPhone ein starkes Passwort vorschlagen, es wird dann in der Passwörter-App gespeichert und per Face ID ausgefüllt.') : null,
    msg, btn);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    msg.className = 'err'; msg.textContent = '';
    const em = email.value.trim(), p = pw.value;
    if (!/^\S+@\S+\.\S+$/.test(em)){ msg.textContent = 'Bitte eine gültige E-Mail-Adresse eingeben.'; return; }
    if (authMode === 'signup' && p.length < 12){ msg.textContent = 'Das Passwort braucht mindestens 12 Zeichen.'; return; }
    if (!p){ msg.textContent = 'Bitte das Passwort eingeben.'; return; }
    btn.disabled = true;
    try {
      if (authMode === 'signup'){
        const j = await authCall('POST', 'signup?redirect_to=' + q(APP_URL), {email:em, password:p, data:{display_name: nm.value.trim() || em.split('@')[0]}});
        if (j.access_token){ setSession(j); await afterLogin(); return; }
        msg.className = 'ok';
        msg.textContent = 'Fast geschafft: Wir haben dir eine E-Mail geschickt. Tippe auf den Link darin, danach bist du angemeldet.';
      } else {
        setSession(await authCall('POST', 'token?grant_type=password', {email:em, password:p}));
        await afterLogin();
      }
    } catch(err){
      msg.textContent = err.server ? err.message : 'Keine Verbindung. Für die Anmeldung brauchst du Internet.';
    } finally { btn.disabled = false; }
  });
  wrap.append(form);
  if (authMode === 'login') wrap.append(h('button', {class:'link', onclick:() => { authMode = 'reset'; render(); }}, 'Passwort vergessen?'));
  wrap.append(h('p', {class:'note'}, 'Deine Daten liegen verschlüsselt übertragen auf Servern in Frankfurt. Andere Haushalte können sie nicht sehen.'));
  return wrap;
}
function viewReset(wrap){
  const msg = h('p', {class:'err', role:'alert'});
  const email = h('input', {type:'email', id:'r-email', autocomplete:'username', inputmode:'email', autocapitalize:'off'});
  const btn = h('button', {class:'primary', type:'submit'}, 'Link zum Zurücksetzen senden');
  const form = h('form', {class:'form', novalidate:true}, h('label', {class:'lbl', for:'r-email'}, 'E-Mail'), email, msg, btn);
  form.addEventListener('submit', async e => {
    e.preventDefault(); msg.className = 'err'; msg.textContent = '';
    const em = email.value.trim();
    if (!/^\S+@\S+\.\S+$/.test(em)){ msg.textContent = 'Bitte eine gültige E-Mail-Adresse eingeben.'; return; }
    btn.disabled = true;
    try {
      await authCall('POST', 'recover?redirect_to=' + q(APP_URL), {email:em});
      msg.className = 'ok'; msg.textContent = 'Falls es ein Konto mit dieser E-Mail gibt, ist ein Link unterwegs.';
    } catch(err){ msg.textContent = err.server ? err.message : 'Keine Verbindung.'; }
    finally { btn.disabled = false; }
  });
  wrap.append(form, h('button', {class:'link', onclick:() => { authMode = 'login'; render(); }}, '‹ Zurück zur Anmeldung'));
  return wrap;
}
function viewNewPassword(){
  const msg = h('p', {class:'err', role:'alert'});
  const pw = h('input', {type:'password', id:'n-pw', autocomplete:'new-password', minlength:'12'});
  const btn = h('button', {class:'primary', type:'submit'}, 'Neues Passwort speichern');
  const form = h('form', {class:'form', novalidate:true}, h('label', {class:'lbl', for:'n-pw'}, 'Neues Passwort (mindestens 12 Zeichen)'), pw, msg, btn);
  form.addEventListener('submit', async e => {
    e.preventDefault(); msg.textContent = '';
    if (pw.value.length < 12){ msg.textContent = 'Mindestens 12 Zeichen.'; return; }
    btn.disabled = true;
    try {
      await ensureToken();
      await authCall('PUT', 'user', {password: pw.value}, session.access_token);
      recovery = false; toast('Passwort geändert'); await afterLogin();
    } catch(err){ msg.textContent = err.server ? err.message : 'Keine Verbindung.'; }
    finally { btn.disabled = false; }
  });
  return h('div', {class:'auth'}, h('h1', {}, 'Neues Passwort'), h('p', {class:'lead'}, 'Lege ein neues Passwort fest.'), form);
}

/* ---------- Ansichten: ohne Haushalt ---------- */
function viewOnboard(){
  const wrap = h('div', {class:'auth'},
    h('h1', {}, 'Willkommen'),
    h('p', {class:'lead'}, 'Lege einen Haushalt an oder tritt mit einem Einladungscode einem bestehenden bei.'));
  wrap.append(h('div', {class:'menu'},
    h('button', {class:'primary', onclick:sheetCreateHousehold}, 'Neuen Haushalt anlegen'),
    h('button', {class:'secondary', onclick:sheetJoin}, 'Mit Code beitreten')),
    h('button', {class:'link', style:'margin-top:20px', onclick:sheetLogout}, 'Abmelden'));
  if (!net.online) wrap.append(h('p', {class:'err'}, 'Du bist offline. Dafür brauchst du Internet.'));
  return wrap;
}

/* ---------- Ansichten: App ---------- */
let ui = {view:'home', area:null, q:'', cat:''};

function viewHome(){
  const hh = curHouse();
  const wrap = h('div', {class:'page'});
  wrap.append(h('div', {class:'top'},
    h('div', {},
      h('div', {class:'eyebrow'}, 'Haushalt'),
      h('button', {class:'house-btn', 'aria-label':'Haushalt wechseln', onclick:sheetHouseholds}, h('h1', {}, hh ? hh.name : '')),
      statusLine()),
    h('button', {class:'icon-btn', 'aria-label':'Einstellungen', onclick:() => go('settings')}, '⚙')));

  const grid = h('div', {class:'tiles'});
  for (const a of AREAS){
    const items = D().products.filter(p => p.area === a.id);
    const exp = items.filter(p => mhdStatus(p).cls === 'expired').length;
    const soon = items.filter(p => mhdStatus(p).cls === 'soon').length;
    const low = items.filter(p => pct(p) <= 25).length;
    grid.append(h('button', {class:'tile tile-' + a.id, onclick:() => go('area', a.id)},
      h('div', {class:'tile-name'}, a.name),
      h('div', {class:'tile-count'}, items.length, h('span', {}, items.length === 1 ? ' Produkt' : ' Produkte')),
      h('div', {class:'tile-badges'},
        exp ? h('span', {class:'badge expired'}, exp + ' abgelaufen') : null,
        soon ? h('span', {class:'badge soon'}, soon + ' bald') : null,
        low ? h('span', {class:'badge low'}, low + ' fast leer') : null)));
  }
  const hist = visibleHistory();
  const waste = hist.filter(x => x.type === 'weggeworfen').length;
  grid.append(h('button', {class:'tile tile-trash', onclick:() => go('trash')},
    h('div', {class:'tile-name'}, 'Weggeworfen / Leer'),
    h('div', {class:'tile-count'}, hist.length, h('span', {}, ' in 30 Tagen')),
    h('div', {class:'tile-badges'}, waste ? h('span', {class:'badge'}, waste + ' weggeworfen') : null)));
  grid.append(h('button', {class:'tile tile-shop', onclick:() => go('shop')},
    h('div', {class:'tile-name'}, 'Einkaufsliste'),
    h('div', {class:'tile-count'}, D().shopping.length, h('span', {}, ' Artikel')),
    h('div', {class:'tile-badges'})));
  wrap.append(grid);

  const alerts = D().products.filter(p => mhdStatus(p).cls).sort(byExpiry);
  if (alerts.length){
    wrap.append(h('h2', {class:'sec'}, 'Bald verbrauchen'));
    for (const p of alerts){
      const st = mhdStatus(p);
      wrap.append(h('button', {class:'alert-row ' + st.cls, onclick:() => sheetConsume(p.id)},
        h('span', {}, h('b', {}, p.name), h('br'), h('small', {class:'muted'}, areaName(p.area))),
        h('span', {class:'card-meta ' + st.cls}, st.text)));
    }
  }
  return wrap;
}

function viewArea(){
  const a = AREAS.find(x => x.id === ui.area);
  const wrap = h('div', {class:'page'}, topBar(a.name));
  const list = h('div', {class:'list'});
  const cats = [...new Set(D().products.filter(p => p.area === a.id).map(p => p.category))].sort((x,y) => x.localeCompare(y,'de'));
  if (ui.cat && !cats.includes(ui.cat)) ui.cat = '';
  const fill = () => {
    const t = ui.q.trim().toLowerCase();
    const items = D().products.filter(p => p.area === a.id && (!ui.cat || p.category === ui.cat) &&
      (!t || p.name.toLowerCase().includes(t) || (p.brand || '').toLowerCase().includes(t) || p.category.toLowerCase().includes(t))).sort(byExpiry);
    list.replaceChildren(...(items.length ? items.map(card) :
      [h('p', {class:'empty'}, t || ui.cat ? 'Nichts gefunden.' : 'Noch keine Produkte. Tippe auf +, um eins einzutragen.')]));
  };
  wrap.append(
    h('div', {class:'searchbar'},
      h('input', {type:'search', id:'search', class:'search', placeholder:'Name oder Kategorie suchen', 'aria-label':'Suchen', value:ui.q, oninput:e => { ui.q = e.target.value; fill(); }}),
      h('select', {class:'filter', id:'catfilter', 'aria-label':'Kategorie filtern', onchange:e => { ui.cat = e.target.value; fill(); }},
        h('option', {value:''}, 'Alle Kategorien'),
        cats.map(c => h('option', {value:c, selected:c === ui.cat}, c)))),
    list,
    h('button', {class:'fab', 'aria-label':'Produkt hinzufügen', onclick:() => sheetEdit(null, {area:a.id})}, '+'));
  fill();
  return wrap;
}

function viewShop(){
  const wrap = h('div', {class:'page'}, topBar('Einkaufsliste'));
  const inp = h('input', {type:'text', id:'shopadd', placeholder:'Artikel hinzufügen, z. B. Gouda', 'aria-label':'Artikel hinzufügen', autocomplete:'off', maxlength:'100'});
  const addName = n => { if (!n) return; addShopping(n, true); setTimeout(() => { const i = document.getElementById('shopadd'); if (i) i.focus(); }, 0); };
  const add = () => addName(inp.value.trim());
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') add(); });
  wrap.append(h('div', {class:'shop-add'}, inp, h('button', {onclick:add}, 'Hinzufügen')),
    h('div', {style:'margin:-6px 0 14px'}, suggestFor(inp, t => addName(t.name))));

  if (!D().shopping.length) wrap.append(h('p', {class:'empty'}, 'Die Einkaufsliste ist leer.'));
  for (const it of D().shopping){
    wrap.append(h('div', {class:'shop-row'},
      h('button', {class:'tick', 'aria-label':it.name + ' abhaken', onclick:() => sheetShopDone(it.id)}),
      h('div', {class:'shop-name'}, it.name, h('small', {}, 'von ' + nameOf(it.created_by))),
      h('button', {class:'x', 'aria-label':it.name + ' entfernen', onclick:() => removeShopping(it, it.name + ' entfernt')}, '✕')));
  }
  const onList = new Set(D().shopping.map(s => s.name.toLowerCase()));
  const sugg = D().products.filter(p => pct(p) <= 25 && !onList.has(p.name.toLowerCase()));
  if (sugg.length){
    wrap.append(h('h2', {class:'sec'}, 'Fast leer – auf die Liste?'),
      h('div', {class:'sugg'}, sugg.map(p => h('button', {onclick:() => addShopping(p.name, true)}, '+ ' + p.name))));
  }
  return wrap;
}

function viewTrash(){
  const wrap = h('div', {class:'page'}, topBar('Weggeworfen / Leer'));
  const t = today();
  const hist = visibleHistory();
  const buckets = [];
  for (let i = 5; i >= 0; i--){
    const end = addDays(t, -i*5), start = addDays(t, -i*5 - 4);
    buckets.push({label:fmtShort(start) + '–' + fmtShort(end), used:0, waste:0, i});
  }
  for (const x of hist){
    const b = buckets.find(b => b.i === Math.floor(daysBetween(parse(x.happened_on), t) / 5));
    if (b) b[x.type === 'weggeworfen' ? 'waste' : 'used']++;
  }
  const used = hist.filter(x => x.type !== 'weggeworfen').length;
  const waste = hist.length - used;
  const max = Math.max(1, ...buckets.map(b => Math.max(b.used, b.waste)));
  const share = hist.length ? Math.round(waste / hist.length * 100) : 0;
  wrap.append(h('div', {class:'stats'},
    h('div', {class:'stats-head'},
      h('div', {class:'stat-big'}, used, h('small', {}, 'verbraucht')),
      h('div', {class:'stat-big'}, waste, h('small', {}, 'weggeworfen')),
      h('div', {class:'stat-big'}, share + ' %', h('small', {}, 'Anteil weggeworfen'))),
    h('div', {class:'bars', 'aria-label':'Verbrauch und Weggeworfenes je 5 Tage'},
      buckets.map(b => h('div', {class:'bar-col'},
        h('div', {class:'bar used', style:'height:' + (b.used / max * 100) + '%', title:b.used + ' verbraucht'}),
        h('div', {class:'bar waste', style:'height:' + (b.waste / max * 100) + '%', title:b.waste + ' weggeworfen'})))),
    h('div', {class:'bar-labels'}, buckets.map(b => h('span', {}, b.label))),
    h('div', {class:'legend'}, h('span', {}, h('i', {class:'lu'}), 'verbraucht'), h('span', {}, h('i', {class:'lw'}), 'weggeworfen'))));

  wrap.append(h('h2', {class:'sec'}, 'Letzte 30 Tage'));
  if (!hist.length) wrap.append(h('p', {class:'empty'}, 'Noch nichts verbraucht oder weggeworfen.'));
  for (const x of hist){
    const left = 30 - daysBetween(parse(x.happened_on), t);
    const w = x.type === 'weggeworfen';
    wrap.append(h('div', {class:'hist'},
      h('div', {}, h('b', {}, x.product_name), h('small', {}, fmt(x.happened_on) + ' · ' + areaName(x.area) + ' · von ' + nameOf(x.created_by) + ' · noch ' + plural(left,'Tag','Tage') + ' sichtbar')),
      h('span', {class:'tag ' + (w ? 'waste' : 'used')}, w ? 'weggeworfen' : 'verbraucht')));
  }
  return wrap;
}

function viewSettings(){
  const wrap = h('div', {class:'page settings'}, topBar('Einstellungen'));
  const hh = curHouse();
  const me = L.me || {};

  // Profil
  wrap.append(h('h2', {class:'sec'}, 'Profil'),
    h('p', {class:'hint'}, 'Angemeldet als ' + (session.user.email || '')),
    h('label', {class:'lbl', for:'s-user'}, 'Dein Name (für „eingetragen von …“)'),
    h('input', {type:'text', class:'field', id:'s-user', maxlength:'40', value:me.display_name || '', onchange:e => {
      const v = e.target.value.trim().slice(0,40);
      if (!v){ e.target.value = me.display_name || ''; return; }
      L.me.display_name = v; queue({kind:'patch', table:'profiles', match:{id:me.id}, fields:{display_name:v}}); toast('Gespeichert');
    }}),
    h('label', {class:'lbl', for:'s-days'}, 'Erinnerung: wie viele Tage vor Ablauf?'),
    h('input', {type:'text', class:'field', inputmode:'numeric', id:'s-days', value:String(remindDays()), onchange:e => {
      const n = Math.round(num(e.target.value));
      if (n >= 0 && n <= 60){ L.me.remind_days = n; queue({kind:'patch', table:'profiles', match:{id:me.id}, fields:{remind_days:n}}); toast('Gespeichert'); }
      else { e.target.value = remindDays(); toast('Bitte 0 bis 60 Tage eingeben'); }
    }}),
    h('label', {class:'lbl'}, 'Erinnerung: wie oft pro Tag?'),
    h('div', {class:'seg'}, [1,2,3].map(n => h('button', {class:(me.remind_freq || 1) === n ? 'on' : '', onclick:() => {
      L.me.remind_freq = n; queue({kind:'patch', table:'profiles', match:{id:me.id}, fields:{remind_freq:n}}); render();
    }}, n + '×'))),
    h('p', {class:'hint', style:'margin-top:8px'}, 'Push-Erinnerungen folgen im nächsten Schritt. Der Vorlauf steuert schon jetzt die orange Markierung.'));

  // Haushalt
  if (hh){
    wrap.append(h('h2', {class:'sec'}, 'Haushalt „' + hh.name + '“'));
    if (isAdmin()){
      wrap.append(h('label', {class:'lbl', for:'s-house'}, 'Name des Haushalts'),
        h('input', {type:'text', class:'field', id:'s-house', maxlength:'60', value:hh.name, onchange:e => {
          const v = e.target.value.trim().slice(0,60);
          if (!v){ e.target.value = hh.name; return; }
          hh.name = v; queue({kind:'patch', table:'households', match:{id:hh.id}, fields:{name:v}}); toast('Gespeichert');
        }}));
    }
    wrap.append(h('label', {class:'lbl'}, 'Mitglieder'));
    for (const m of D().members){
      const self = L.me && m.user_id === L.me.id;
      wrap.append(h('div', {class:'member'},
        h('div', {}, nameOf(m.user_id) + (self ? ' (du)' : ''), h('small', {}, (m.role === 'admin' ? 'Admin · ' : '') + 'dabei seit ' + new Date(m.joined_at).toLocaleDateString('de-DE'))),
        isAdmin() && !self ? h('button', {class:'x', 'aria-label':nameOf(m.user_id) + ' entfernen', onclick:() => sheetRemoveMember(m)}, '✕') : null));
    }
    if (isAdmin()) wrap.append(h('div', {class:'menu', style:'margin-top:8px'}, h('button', {class:'menu-item', onclick:sheetInvite}, 'Jemanden einladen (Code erzeugen)')));
    wrap.append(h('label', {class:'check', for:'s-notify', style:'margin-top:8px'},
      h('input', {type:'checkbox', id:'s-notify', checked: hh.notify !== false, onchange:e => {
        hh.notify = e.target.checked;
        queue({kind:'patch', table:'household_members', match:{household_id:hh.id, user_id:L.me.id}, fields:{notify:hh.notify}});
      }}), 'Erinnerungen für diesen Haushalt erhalten'));
    wrap.append(h('div', {class:'menu', style:'margin-top:8px'}, h('button', {class:'menu-item danger', onclick:sheetLeave}, 'Haushalt verlassen')));
  }

  // Haushalte
  wrap.append(h('h2', {class:'sec'}, 'Haushalte'),
    h('div', {class:'menu'},
      h('button', {class:'menu-item', onclick:sheetHouseholds}, 'Haushalt wechseln'),
      h('button', {class:'menu-item', onclick:sheetCreateHousehold}, 'Neuen Haushalt anlegen'),
      h('button', {class:'menu-item', onclick:sheetJoin}, 'Mit Code beitreten')));

  // Kategorien
  wrap.append(h('h2', {class:'sec'}, 'Eigene Kategorien'));
  if (!D().cats.length) wrap.append(h('p', {class:'hint'}, 'Noch keine. Neue legst du beim Eintragen eines Produkts an.'));
  for (const c of D().cats){
    wrap.append(h('div', {class:'cat-row'}, c, h('button', {class:'x', 'aria-label':c + ' löschen', onclick:() => act('Kategorie ' + c + ' gelöscht', push => {
      D().cats = D().cats.filter(x => x !== c);
      push({kind:'delete', table:'custom_categories', match:{household_id:L.current, name:c}});
    })}, '✕')));
  }

  // Konto
  wrap.append(h('h2', {class:'sec'}, 'Konto und Daten'),
    h('div', {class:'menu'},
      h('button', {class:'menu-item', onclick:() => { toast('Synchronisiere …'); sync(); }}, 'Jetzt synchronisieren'),
      h('button', {class:'menu-item danger', onclick:sheetLogout}, 'Abmelden')),
    h('p', {class:'note'}, L.lastSync ? 'Zuletzt synchronisiert: ' + new Date(L.lastSync).toLocaleString('de-DE') : 'Noch nicht synchronisiert.'));
  return wrap;
}

/* ---------- Sheets ---------- */
function openSheet(title, body){
  const ov = h('div', {class:'overlay'},
    h('div', {class:'sheet', role:'dialog', 'aria-modal':'true', 'aria-label':title},
      h('div', {class:'sheet-head'}, h('h2', {}, title), h('button', {class:'icon-btn', 'aria-label':'Schließen', onclick:closeSheet}, '✕')),
      body));
  ov.addEventListener('click', e => { if (e.target === ov) closeSheet(); });
  document.getElementById('sheet-root').replaceChildren(ov);
}
function closeSheet(){ document.getElementById('sheet-root').replaceChildren(); }
const mbtn = (label, fn, cls) => h('button', {class:'menu-item ' + (cls || ''), onclick:fn}, label);
function needOnline(){
  if (net.online) return true;
  toast('Dafür brauchst du eine Internetverbindung');
  return false;
}

function sheetMenu(id){
  const p = find(id); if (!p) return;
  openSheet(p.name, h('div', {class:'menu'},
    mbtn('Verbrauch eintragen', () => sheetConsume(id)),
    mbtn('Auf Einkaufsliste setzen', () => { closeSheet(); addShopping(p.name, true); }),
    h('div', {class:'menu-label'}, 'Verschieben nach'),
    AREAS.filter(a => a.id !== p.area).map(a => mbtn(a.name, () => { closeSheet(); act(p.name + ' → ' + a.name, push => {
      const x = find(id); x.area = a.id; x.updated_by = L.me.id;
      push({kind:'patch', table:'products', match:{id}, fields:{area:a.id}});
    }); })),
    h('div', {class:'menu-label'}, 'Weitere'),
    mbtn('Bearbeiten', () => sheetEdit(id)),
    mbtn('Löschen', () => { closeSheet(); act(p.name + ' gelöscht', push => {
      D().products = D().products.filter(x => x.id !== id);
      push({kind:'delete', table:'products', match:{id}});
    }); }, 'danger')));
}

function sheetConsume(id){
  const p = find(id); if (!p) return;
  const body = h('div', {class:'form'});
  if (p.mode === 'slider'){
    let lvl = p.level;
    const pv = h('div', {class:'pie-wrap'}, pie(lvl*10, true));
    const lab = h('div', {class:'slider-label'}, 'Füllstand ' + lvl + ' von 10');
    body.append(pv, lab,
      h('input', {type:'range', id:'c-level', min:0, max:10, step:1, value:String(lvl), class:'range', 'aria-label':'Füllstand', oninput:e => {
        lvl = Number(e.target.value);
        pv.replaceChildren(pie(lvl*10, true));
        lab.textContent = lvl === 0 ? 'Leer' : 'Füllstand ' + lvl + ' von 10';
      }}),
      h('div', {class:'range-scale'}, h('span', {}, '0 = leer'), h('span', {}, '10 = voll')),
      h('button', {class:'primary', onclick:() => {
        closeSheet();
        if (lvl === 0) finish(id, 'verbraucht');
        else if (lvl !== p.level) act(p.name + ': Füllstand ' + lvl + '/10', push => {
          const x = find(id); x.level = lvl; x.updated_by = L.me.id;
          push({kind:'insert', table:'consumptions', row:{id:uid(), product_id:id, household_id:L.current, level:lvl}});
        });
      }}, 'Speichern'));
  } else {
    const group = UNIT_GROUP[p.unit];
    const units = group ? UNITS.filter(u => UNIT_GROUP[u] === group) : [p.unit];
    const def = p.unit === 'kg' ? 'g' : p.unit === 'l' ? 'ml' : p.unit;
    const inp = h('input', {type:'text', id:'c-amount', inputmode:'decimal', placeholder:'Menge', class:'grow', 'aria-label':'Verbrauchte Menge', autocomplete:'off'});
    const us = h('select', {id:'c-unit', 'aria-label':'Einheit'}, units.map(u => h('option', {value:u, selected:u === def}, u)));
    const err = h('p', {class:'err'});
    body.append(h('div', {class:'pie-wrap'}, pie(pct(p), true)),
      h('p', {class:'center muted', style:'margin:0'}, 'Noch ' + fmtNum(p.amount) + ' ' + p.unit),
      h('label', {class:'lbl', for:'c-amount'}, 'Wie viel wurde verbraucht?'),
      h('div', {class:'row'}, inp, us), err,
      h('button', {class:'primary', onclick:() => {
        const n = num(inp.value);
        if (!(n > 0)){ err.textContent = 'Bitte eine Menge eingeben.'; inp.focus(); return; }
        const used = round(group ? n * FACTOR[us.value] / FACTOR[p.unit] : n);
        const rest = Math.max(0, round(p.amount - used));
        closeSheet();
        if (rest <= 0) finish(id, 'verbraucht');
        else act(fmtNum(n) + ' ' + us.value + ' ' + p.name + ' verbraucht', push => {
          const x = find(id); x.amount = rest; x.updated_by = L.me.id;
          push({kind:'insert', table:'consumptions', row:{id:uid(), product_id:id, household_id:L.current, amount:used}});
        });
      }}, 'Verbrauch speichern'));
  }
  if (!p.opened) body.append(h('button', {class:'secondary', onclick:() => { closeSheet(); act(p.name + ' als geöffnet markiert', push => {
    const x = find(id); x.opened = iso(today()); x.updated_by = L.me.id;
    push({kind:'patch', table:'products', match:{id}, fields:{opened:x.opened}});
  }); }}, 'Heute geöffnet'));
  body.append(h('div', {class:'row two'},
    h('button', {class:'secondary', onclick:() => { closeSheet(); finish(id, 'verbraucht'); }}, 'Leer'),
    h('button', {class:'secondary danger', onclick:() => { closeSheet(); finish(id, 'weggeworfen'); }}, 'Weggeworfen')));
  openSheet(p.name, body);
}

function finish(id, type){
  const p = find(id); if (!p) return;
  act(p.name + (type === 'verbraucht' ? ' ist leer' : ' weggeworfen'), push => {
    const row = {id:uid(), household_id:L.current, product_name:p.name, brand:p.brand || null, category:p.category, area:p.area, type, happened_on:iso(today()), created_by:L.me.id};
    D().history.unshift(row);
    D().products = D().products.filter(x => x.id !== id);
    push({kind:'insert', table:'history', row:Object.assign({}, row, {created_by:undefined})});
    push({kind:'delete', table:'products', match:{id}});
  }, [{label:'Auf Liste', fn:() => addShopping(p.name, true)}]);
}

function sheetEdit(id, preset){
  const ex = id ? find(id) : null;
  const t = ex ? Object.assign({}, ex) : Object.assign({name:'', brand:'', category:'Sonstiges', area:'fridge', mode:'exact', unit:'Stück', initial:1, amount:1, level:10, mhd:'', opened:'', open_days:''}, preset || {});
  let mode = t.mode || 'exact';

  const nameI = h('input', {type:'text', id:'e-name', value:t.name || '', autocomplete:'off', maxlength:'100'});
  const brandI = h('input', {type:'text', id:'e-brand', value:t.brand || '', autocomplete:'off', maxlength:'60'});
  const cats = allCats(); if (t.category && !cats.includes(t.category)) cats.push(t.category);
  const catS = h('select', {id:'e-cat'}, cats.map(c => h('option', {value:c, selected:c === t.category}, c)));
  const newCatI = h('input', {type:'text', id:'e-newcat', placeholder:'oder neue Kategorie anlegen', autocomplete:'off', maxlength:'60', 'aria-label':'Neue Kategorie'});
  const areaS = h('select', {id:'e-area'}, AREAS.map(a => h('option', {value:a.id, selected:a.id === t.area}, a.name)));

  const amountI = h('input', {type:'text', id:'e-amount', inputmode:'decimal', class:'grow', value:t.amount != null ? fmtNum(t.amount) : '', autocomplete:'off', 'aria-label':ex ? 'Aktuelle Menge' : 'Menge'});
  const unitS = h('select', {id:'e-unit', 'aria-label':'Einheit'}, UNITS.map(u => h('option', {value:u, selected:u === (t.unit || 'Stück')}, u)));
  const initI = h('input', {type:'text', id:'e-initial', inputmode:'decimal', value:t.initial != null ? fmtNum(t.initial) : '', autocomplete:'off'});
  const exactSec = h('div', {class:'form'},
    h('label', {class:'lbl', for:'e-amount'}, ex ? 'Aktuelle Menge' : 'Menge'),
    h('div', {class:'row'}, amountI, unitS),
    ex ? h('label', {class:'lbl', for:'e-initial'}, 'Menge, wenn voll (für das Kreisdiagramm)') : null,
    ex ? initI : null);

  let lvl = t.level != null ? t.level : 10;
  const lvlLab = h('div', {class:'slider-label'}, 'Füllstand ' + lvl + ' von 10');
  const sliderSec = h('div', {class:'form'},
    h('p', {class:'hint'}, 'Für Produkte, die man schlecht wiegt oder zählt, z. B. Käse in Scheiben.'),
    lvlLab,
    h('input', {type:'range', id:'e-level', min:1, max:10, step:1, value:String(lvl), class:'range', 'aria-label':'Füllstand', oninput:e => { lvl = Number(e.target.value); lvlLab.textContent = 'Füllstand ' + lvl + ' von 10'; }}));

  const segE = h('button', {type:'button'}, 'Exakt (g, kg, Stück …)');
  const segS = h('button', {type:'button'}, 'Regler (0–10)');
  const setMode = m => { mode = m; segE.className = m === 'exact' ? 'on' : ''; segS.className = m === 'slider' ? 'on' : ''; exactSec.style.display = m === 'exact' ? '' : 'none'; sliderSec.style.display = m === 'slider' ? '' : 'none'; };
  segE.addEventListener('click', () => setMode('exact'));
  segS.addEventListener('click', () => setMode('slider'));

  const mhdI = h('input', {type:'date', id:'e-mhd', value:t.mhd || ''});
  const noMhd = h('input', {type:'checkbox', id:'e-nomhd', checked: !!ex && !ex.mhd});
  const openedI = h('input', {type:'date', id:'e-opened', value:t.opened || ''});
  const openDaysI = h('input', {type:'text', id:'e-opendays', inputmode:'numeric', value:t.open_days ? String(t.open_days) : '', placeholder:'z. B. 3', autocomplete:'off'});
  const err = h('p', {class:'err', role:'alert'});

  const applyTpl = tp => {
    brandI.value = tp.brand || '';
    if (tp.category){ if (![...catS.options].some(o => o.value === tp.category)) catS.append(h('option', {value:tp.category}, tp.category)); catS.value = tp.category; }
    if (!preset || !preset.area || preset.shopId) areaS.value = tp.area || areaS.value;
    if (tp.mode === 'slider') setMode('slider');
    else { setMode('exact'); unitS.value = tp.unit || 'Stück'; amountI.value = tp.initial != null ? fmtNum(tp.initial) : ''; }
    openDaysI.value = tp.open_days ? String(tp.open_days) : '';
  };
  if (!ex) nameI.addEventListener('change', () => { const tp = D().templates[nameI.value.trim().toLowerCase()]; if (tp) applyTpl(tp); });
  const nameSugg = ex ? null : suggestFor(nameI, tp => { nameI.value = tp.name; applyTpl(tp); mhdI.focus(); });

  const saveIt = () => {
    err.textContent = '';
    const name = nameI.value.trim().slice(0,100);
    if (!name){ err.textContent = 'Bitte einen Namen eingeben.'; nameI.focus(); return; }
    const newCat = newCatI.value.trim().slice(0,60);
    const category = newCat || catS.value;
    let amount = null, initial = null, unit = null;
    if (mode === 'exact'){
      amount = round(num(amountI.value));
      if (!(amount > 0)){ err.textContent = 'Bitte eine Menge größer als 0 eingeben.'; amountI.focus(); return; }
      unit = unitS.value;
      initial = ex ? round(num(initI.value)) : amount;
      if (!(initial > 0) || initial < amount) initial = amount;
    }
    if (!noMhd.checked && !mhdI.value){ err.textContent = 'Bitte das MHD eintragen oder „Kein MHD“ ankreuzen.'; mhdI.focus(); return; }
    const od = Math.round(num(openDaysI.value));
    const data = {name, brand:brandI.value.trim().slice(0,60) || null, category, area:areaS.value, mode, unit, initial, amount, level: mode === 'slider' ? lvl : 10,
      mhd: noMhd.checked ? null : mhdI.value, opened: openedI.value || null, open_days: od > 0 && od <= 365 ? od : null};
    closeSheet();
    act(ex ? name + ' gespeichert' : name + ' eingetragen in ' + areaName(data.area), push => {
      if (newCat && !allCats().includes(newCat)){
        D().cats.push(newCat);
        push({kind:'insert', table:'custom_categories', row:{household_id:L.current, name:newCat}});
      }
      if (ex){
        const x = find(id); const fields = {};
        for (const k in data) if (data[k] !== x[k]) fields[k] = data[k];
        Object.assign(x, data); x.updated_by = L.me.id;
        if (Object.keys(fields).length) push({kind:'patch', table:'products', match:{id}, fields});
      } else {
        const row = Object.assign({id:uid(), household_id:L.current}, data);
        D().products.push(Object.assign({created_by:L.me.id, updated_by:L.me.id}, row));
        push({kind:'insert', table:'products', row});
      }
      const tpl = {name, brand:data.brand, category, area:data.area, mode, unit, initial, open_days:data.open_days};
      D().templates[name.toLowerCase()] = Object.assign({last:Date.now()}, tpl);
      push({kind:'upsert', table:'templates', onConflict:'household_id,name_key', row:{household_id:L.current, name_key:name.toLowerCase(), data:tpl, last_used:new Date().toISOString()}});
      if (preset && preset.shopId){
        D().shopping = D().shopping.filter(s => s.id !== preset.shopId);
        push({kind:'delete', table:'shopping_items', match:{id:preset.shopId}});
      }
    });
  };

  const body = h('div', {class:'form'},
    h('label', {class:'lbl', for:'e-name'}, 'Name'), nameI, nameSugg,
    !ex ? h('p', {class:'hint'}, 'Tippe z. B. „Gouda“: Schon gekaufte Produkte erscheinen als Vorschlag und füllen alles außer dem MHD aus.') : null,
    h('label', {class:'lbl', for:'e-brand'}, 'Marke (optional)'), brandI,
    h('label', {class:'lbl', for:'e-cat'}, 'Kategorie'), catS, newCatI,
    h('label', {class:'lbl', for:'e-area'}, 'Bereich'), areaS,
    h('label', {class:'lbl'}, 'Menge erfassen'), h('div', {class:'seg'}, segE, segS),
    exactSec, sliderSec,
    h('label', {class:'lbl', for:'e-mhd'}, 'Mindesthaltbarkeitsdatum'), mhdI,
    h('label', {class:'check', for:'e-nomhd'}, noMhd, 'Kein MHD (z. B. Obst, Gemüse)'),
    h('label', {class:'lbl', for:'e-opened'}, 'Geöffnet am (optional)'), openedI,
    h('label', {class:'lbl', for:'e-opendays'}, 'Nach dem Öffnen haltbar (Tage, optional)'), openDaysI,
    err,
    h('button', {class:'primary', onclick:saveIt}, ex ? 'Änderungen speichern' : 'Eintragen'));
  setMode(mode);
  if (!ex && preset && preset.shopId){
    const tp = D().templates[(t.name || '').toLowerCase()];
    if (tp) applyTpl(tp);
  }
  openSheet(ex ? 'Bearbeiten' : 'Neues Produkt', body);
}

function addShopping(name, withToast){
  name = name.trim().slice(0,100);
  if (!name) return;
  if (D().shopping.some(s => s.name.toLowerCase() === name.toLowerCase())){ if (withToast) toast(name + ' steht schon auf der Liste'); return; }
  act(name + ' steht auf der Einkaufsliste', push => {
    const row = {id:uid(), household_id:L.current, name};
    D().shopping.push(Object.assign({created_by:L.me.id}, row));
    push({kind:'insert', table:'shopping_items', row});
  });
}
function removeShopping(it, msg){
  act(msg, push => {
    D().shopping = D().shopping.filter(s => s.id !== it.id);
    push({kind:'delete', table:'shopping_items', match:{id:it.id}});
  });
}
function sheetShopDone(shopId){
  const it = D().shopping.find(s => s.id === shopId); if (!it) return;
  openSheet(it.name, h('div', {class:'menu'},
    h('p', {class:'hint'}, 'Gekauft? Übernimm den Artikel direkt in den Vorrat. Gespeicherte Einstellungen werden ausgefüllt, du ergänzt nur das MHD.'),
    mbtn('In den Vorrat übernehmen', () => sheetEdit(null, {name:it.name, shopId:it.id})),
    mbtn('Nur abhaken', () => { closeSheet(); removeShopping(it, it.name + ' abgehakt'); })));
}

/* ---------- Haushalte ---------- */
function sheetHouseholds(){
  openSheet('Haushalt wechseln', h('div', {class:'menu'},
    L.households.map(x => mbtn(x.name + (x.role === 'admin' ? ' · Admin' : ''), () => { closeSheet(); switchHousehold(x.id); }, x.id === L.current ? 'on' : '')),
    h('div', {class:'menu-label'}, 'Weitere'),
    mbtn('Neuen Haushalt anlegen', sheetCreateHousehold),
    mbtn('Mit Code beitreten', sheetJoin)));
}
async function switchHousehold(hid){
  L.current = hid; saveL(); go('home');
  if (!L.outbox.length) sync();
}
function sheetCreateHousehold(){
  const inp = h('input', {type:'text', id:'h-name', maxlength:'60', placeholder:'z. B. VorratAB', autocomplete:'off'});
  const err = h('p', {class:'err', role:'alert'});
  const btn = h('button', {class:'primary'}, 'Anlegen');
  btn.addEventListener('click', async () => {
    const name = inp.value.trim();
    if (!name){ err.textContent = 'Bitte einen Namen eingeben.'; return; }
    if (!needOnline()) return;
    btn.disabled = true;
    try {
      const hid = await rpc('create_household', {p_name:name});
      L.current = hid; await loadAccount(); L.data[hid] = emptyData(); saveL();
      closeSheet(); go('home'); toast('Haushalt „' + name + '“ angelegt. Du bist Admin.'); sync();
    } catch(e){ err.textContent = e.server ? e.message : 'Keine Verbindung.'; btn.disabled = false; }
  });
  openSheet('Neuer Haushalt', h('div', {class:'form'}, h('label', {class:'lbl', for:'h-name'}, 'Name'), inp, h('p', {class:'hint'}, 'Du wirst Admin und kannst andere per Code einladen.'), err, btn));
}
function sheetJoin(){
  const inp = h('input', {type:'text', id:'j-code', maxlength:'20', placeholder:'12 Zeichen', autocomplete:'off', autocapitalize:'characters', spellcheck:'false'});
  const err = h('p', {class:'err', role:'alert'});
  const btn = h('button', {class:'primary'}, 'Beitreten');
  btn.addEventListener('click', async () => {
    const code = inp.value.replace(/[^A-Za-z0-9]/g, '');
    if (code.length < 12){ err.textContent = 'Der Code hat 12 Zeichen.'; return; }
    if (!needOnline()) return;
    btn.disabled = true;
    try {
      const hid = await rpc('join_household', {p_code:code});
      L.current = hid; await loadAccount(); saveL();
      closeSheet(); go('home'); toast('Willkommen im Haushalt „' + ((curHouse() || {}).name || '') + '“'); sync();
    } catch(e){ err.textContent = e.server ? e.message : 'Keine Verbindung.'; btn.disabled = false; }
  });
  openSheet('Mit Code beitreten', h('div', {class:'form'}, h('label', {class:'lbl', for:'j-code'}, 'Einladungscode'), inp, h('p', {class:'hint'}, 'Den Code bekommst du vom Admin des Haushalts. Er gilt 24 Stunden und nur einmal.'), err, btn));
}
async function sheetInvite(){
  if (!needOnline()) return;
  try {
    const code = await rpc('create_invite', {p_household:L.current});
    const pretty = code.replace(/(.{4})(?=.)/g, '$1-');
    const copyBtn = h('button', {class:'secondary'}, 'Code kopieren');
    copyBtn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(pretty); copyBtn.textContent = 'Kopiert'; } catch(e){ copyBtn.textContent = 'Bitte von Hand abschreiben'; }
    });
    openSheet('Einladungscode', h('div', {class:'form'},
      h('div', {class:'code'}, pretty),
      h('p', {class:'hint'}, 'Gib den Code persönlich oder per Nachricht weiter. Er gilt 24 Stunden und funktioniert nur einmal. Wer ihn hat, kann dem Haushalt beitreten, also nicht öffentlich teilen.'),
      copyBtn));
  } catch(e){ toast(e.server ? e.message : 'Keine Verbindung'); }
}
function sheetRemoveMember(m){
  const n = nameOf(m.user_id);
  openSheet(n + ' entfernen?', h('div', {class:'menu'},
    h('p', {class:'hint'}, n + ' verliert sofort den Zugriff auf diesen Haushalt. Einträge bleiben erhalten.'),
    mbtn('Ja, entfernen', async () => {
      if (!needOnline()) return;
      try { await rpc('remove_member', {p_household:L.current, p_user:m.user_id}); closeSheet(); toast(n + ' entfernt'); sync(); }
      catch(e){ toast(e.server ? e.message : 'Keine Verbindung'); }
    }, 'danger'),
    mbtn('Abbrechen', closeSheet)));
}
function sheetLeave(){
  const hh = curHouse(); if (!hh) return;
  const last = D().members.length <= 1;
  openSheet('Haushalt verlassen?', h('div', {class:'menu'},
    h('p', {class:'hint'}, last
      ? 'Du bist das letzte Mitglied. Wenn du austrittst, wird „' + hh.name + '“ mit allen Produkten, dem Verlauf und der Einkaufsliste endgültig gelöscht.'
      : 'Du verlierst den Zugriff auf „' + hh.name + '“.' + (hh.role === 'admin' ? ' Die Admin-Rolle geht an das Mitglied, das am längsten dabei ist.' : '')),
    mbtn(last ? 'Austreten und alles löschen' : 'Ja, verlassen', async () => {
      if (!needOnline()) return;
      if (L.outbox.some(o => o.table !== 'profiles')){ toast('Bitte warte, bis alle Änderungen gespeichert sind'); return; }
      try {
        await rpc('leave_household', {p_household:hh.id});
        delete L.data[hh.id]; L.current = null;
        await loadAccount(); saveL(); closeSheet(); go('home'); toast('Haushalt verlassen'); sync();
      } catch(e){ toast(e.server ? e.message : 'Keine Verbindung'); }
    }, 'danger'),
    mbtn('Abbrechen', closeSheet)));
}

function sheetLogout(){
  const n = L ? L.outbox.length : 0;
  openSheet('Abmelden?', h('div', {class:'menu'},
    h('p', {class:'hint'}, n ? plural(n,'Änderung ist','Änderungen sind') + ' noch nicht gespeichert und gehen beim Abmelden verloren. Verbinde dich zuerst mit dem Internet.'
      : 'Die Daten werden von diesem Gerät gelöscht. Nach dem Anmelden sind sie wieder da.'),
    mbtn('Abmelden', async () => {
      closeSheet();
      try { if (session) await authCall('POST', 'logout', null, session.access_token); } catch(e){}
      forceLogout('Du bist abgemeldet.');
    }, 'danger'),
    mbtn('Abbrechen', closeSheet)));
}
function forceLogout(msg){
  if (session) store.del('vorrat-local-' + session.user.id);
  store.del('vorrat-session');
  session = null; L = null; authMode = 'login';
  closeSheet(); render();
  if (msg) toast(msg);
}

/* ---------- Toast ---------- */
let toastTimer;
function toast(msg, actions){
  const el = document.getElementById('toast');
  el.replaceChildren(h('span', {}, msg), ...(actions || []).map(a => h('button', {onclick:() => { hideToast(); a.fn(); }}, a.label)));
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, actions && actions.length ? UNDO_MS : 3000);
}
function hideToast(){ document.getElementById('toast').classList.remove('show'); }

/* ---------- Navigation und Start ---------- */
let recovery = false;
function go(view, area){
  ui.view = view; ui.area = area || null;
  if (view === 'area'){ ui.q = ''; ui.cat = ''; }
  closeSheet(); render(); window.scrollTo(0, 0);
}
function render(){
  const app = document.getElementById('app');
  let v;
  if (!session) v = viewAuth();
  else if (recovery) v = viewNewPassword();
  else if (!L || !L.me) v = h('div', {class:'auth'}, h('p', {class:'muted'}, net.online ? 'Lade deine Daten …' : 'Keine Verbindung. Beim ersten Start braucht die App Internet.'));
  else if (!L.current) v = viewOnboard();
  else v = ({home:viewHome, area:viewArea, shop:viewShop, trash:viewTrash, settings:viewSettings}[ui.view] || viewHome)();
  app.replaceChildren(v);
}
async function afterLogin(){
  loadLocal(); render();
  await sync();
}
async function handleRedirect(){
  // Rückkehr vom Bestätigungs- oder Passwort-Link: #access_token=…&refresh_token=…&type=…
  if (!location.hash || location.hash.length < 2) return;
  const p = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
  if (p.get('error_description') || p.get('error')){
    toast((p.get('error_description') || 'Der Link ist ungültig oder abgelaufen.').replace(/\+/g, ' '));
    return;
  }
  const at = p.get('access_token'), rt = p.get('refresh_token');
  if (!at || !rt) return;
  try {
    const user = await authCall('GET', 'user', null, at);
    setSession({access_token:at, refresh_token:rt, expires_in:p.get('expires_in'), expires_at:Number(p.get('expires_at')) || null, user});
    if (p.get('type') === 'recovery') recovery = true;
    else toast('E-Mail bestätigt, du bist angemeldet');
  } catch(e){ toast('Der Link konnte nicht verwendet werden. Bitte melde dich an.'); }
}

window.addEventListener('online', () => { net.online = true; sync(); });
window.addEventListener('offline', () => { net.online = false; render(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
setInterval(() => { if (document.visibilityState === 'visible') sync(); }, 60000);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

(async () => {
  await handleRedirect();
  if (session){ loadLocal(); render(); if (!recovery) sync(); }
  else render();
})();
}
