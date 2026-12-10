'use strict';
/* Saṃskṛtam — a Duolingo-style Sanskrit trainer (popup UI).
   No inline handlers (MV3 CSP): everything goes through data-act delegation. */

const HAS_CHROME = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
const MAX_HEARTS = 5;
const HEART_MS = 30 * 60 * 1000; // one heart back every 30 minutes
const MAX_LEVEL = 3;
const LESSON_LEN = 10;

/* ---------------- state & storage ---------------- */
const defaults = () => ({
  xp: 0, streak: 0, lastActive: null, dailyXp: 0, dailyDate: null, dailyGoal: 20,
  hearts: MAX_HEARTS, heartsTs: Date.now(), units: {}, weak: {}, seen: {},
  sound: true, reminders: true, lessons: 0, bestStreak: 0,
});
const Store = {
  async load() {
    let s = null;
    try {
      s = HAS_CHROME ? (await chrome.storage.local.get('state')).state : JSON.parse(localStorage.getItem('state'));
    } catch (e) { /* fresh start */ }
    return Object.assign(defaults(), s || {});
  },
  async save() {
    if (HAS_CHROME) await chrome.storage.local.set({ state: S });
    else localStorage.setItem('state', JSON.stringify(S));
  },
};

const dayStr = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); return dayStr(d); };

let S;            // persisted state
let view = 'learn';
let openUnit = null;
let L = null;     // live lesson
let resetArmed = false;

function tickState() {
  const now = Date.now();
  if (S.hearts < MAX_HEARTS) {
    const gained = Math.floor((now - S.heartsTs) / HEART_MS);
    if (gained > 0) {
      S.hearts = Math.min(MAX_HEARTS, S.hearts + gained);
      S.heartsTs = S.hearts >= MAX_HEARTS ? now : S.heartsTs + gained * HEART_MS;
    }
  } else S.heartsTs = now;
  if (S.dailyDate !== dayStr()) { S.dailyDate = dayStr(); S.dailyXp = 0; }
  if (S.lastActive && S.lastActive !== dayStr() && S.lastActive !== yesterday()) S.streak = 0;
}

/* ---------------- helpers ---------------- */
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const uniq = (a) => [...new Set(a)];

// Index items: each knows its unit.
const ITEMS = [];
COURSE.forEach((u, ui) => u.items.forEach((it, ii) => { it.key = `${u.id}:${ii}`; it.unit = u; it.ui = ui; ITEMS.push(it); }));
const byKey = Object.fromEntries(ITEMS.map((it) => [it.key, it]));
const meaning = (it) => (it.unit.kind === 'letters' ? it.tr : it.en);
const level = (u) => S.units[u.id] || 0;
const unlocked = (i) => i === 0 || level(COURSE[i - 1]) >= 1;

// Forgiving romanization compare: diacritics optional, "aa"=ā, "sh"=ś/ṣ, etc.
function normTr(s) {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/aa/g, 'a').replace(/ii/g, 'i').replace(/uu/g, 'u').replace(/ee/g, 'e').replace(/oo/g, 'o')
    .replace(/sh/g, 's').replace(/ri/g, 'r').replace(/[^a-z]/g, '');
}
const normEn = (s) => s.toLowerCase().replace(/[^a-z' ]/g, ' ').replace(/\s+/g, ' ').trim();

/* ---------------- audio ---------------- */
let VOICE = null;
function pickVoice() {
  const vs = window.speechSynthesis ? speechSynthesis.getVoices() : [];
  VOICE = vs.find((v) => /^sa\b/i.test(v.lang)) || vs.find((v) => /^hi\b/i.test(v.lang)) ||
          vs.find((v) => /^(mr|ne)\b/i.test(v.lang)) || null;
}
if (window.speechSynthesis) { pickVoice(); speechSynthesis.onvoiceschanged = () => { const had = !!VOICE; pickVoice(); if (!had && VOICE && !L) render(); }; }
function speak(text) {
  if (!VOICE) return;
  const u = new SpeechSynthesisUtterance(text.replace(/[?]/g, ''));
  u.voice = VOICE; u.lang = VOICE.lang; u.rate = 0.75;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
}
let AC;
function tones(freqs, dur = 0.11) {
  if (!S.sound) return;
  try {
    AC = AC || new AudioContext();
    const t = AC.currentTime;
    freqs.forEach((f, i) => {
      const o = AC.createOscillator(), g = AC.createGain();
      o.type = 'triangle'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + i * dur);
      g.gain.exponentialRampToValueAtTime(0.18, t + i * dur + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + (i + 1) * dur + 0.05);
      o.connect(g).connect(AC.destination); o.start(t + i * dur); o.stop(t + (i + 1) * dur + 0.08);
    });
  } catch (e) { /* audio unavailable */ }
}
const sfx = { right: () => tones([660, 990]), wrong: () => tones([240, 190], 0.14), done: () => tones([523, 659, 784, 1047], 0.1) };

/* ---------------- exercise generation ---------------- */
function distractors(it, get, n = 3) {
  const target = get(it);
  let pool = it.unit.items.filter((x) => get(x) !== target);
  if (pool.length < n) pool = pool.concat(ITEMS.filter((x) => x.unit !== it.unit && x.unit.kind === it.unit.kind && get(x) !== target));
  return uniq(shuffle(pool).map(get)).slice(0, n);
}

function makeEx(type, it) {
  if (type === 'listen' && !VOICE) type = 'select';
  if (type.startsWith('build') && it.unit.kind !== 'sentences') type = 'reverse';
  if (type === 'type' && it.unit.kind === 'sentences') type = 'build_sa';
  const ex = { type, it };
  if (type === 'select') { ex.answer = meaning(it); ex.options = shuffle([ex.answer, ...distractors(it, meaning)]); }
  else if (type === 'reverse' || type === 'listen') { ex.answer = it.sa; ex.options = shuffle([it.sa, ...distractors(it, (x) => x.sa)]); }
  else if (type === 'type') { ex.answer = it.tr; }
  else if (type === 'build_en' || type === 'build_sa') {
    const toSa = type === 'build_sa';
    const words = toSa ? it.sa.split(' ') : it.en.split(' ');
    const others = it.unit.items.filter((x) => x !== it).flatMap((x) => (toSa ? x.sa : x.en).split(' '));
    const lower = words.map((w) => w.toLowerCase());
    const extra = uniq(shuffle(others)).filter((w) => !lower.includes(w.toLowerCase())).slice(0, Math.max(3, 6 - words.length));
    ex.words = words;
    ex.bank = shuffle([...words, ...extra]).map((w, i) => ({ id: i, w }));
  }
  return ex;
}

function buildLesson(ui) {
  const unit = COURSE[ui];
  const lvl = level(unit);
  const items = shuffle(unit.items);
  const review = ITEMS.filter((x) => x.ui < ui && level(x.unit) > 0);
  const plan = unit.kind === 'sentences'
    ? ['select', 'build_en', 'build_sa', 'build_en', 'reverse', 'build_sa', 'build_en', 'build_sa', 'select']
    : lvl === 0
      ? ['select', 'reverse', 'select', 'listen', 'reverse', 'type', 'select', 'listen', 'type']
      : ['reverse', 'listen', 'type', 'select', 'type', 'listen', 'reverse', 'type', 'select'];
  const queue = [];
  let i = 0;
  plan.forEach((type, n) => {
    const it = review.length && (n === 4 || n === 8) && Math.random() < 0.7 ? pick(review) : items[i++ % items.length];
    queue.push(makeEx(type, it));
  });
  if (unit.kind !== 'sentences') queue.splice(5, 0, { type: 'match', items: shuffle(unit.items).slice(0, 5) });
  return queue.slice(0, LESSON_LEN);
}

function practicePool() {
  return ITEMS.filter((x) => level(x.unit) > 0);
}
function buildPractice() {
  const pool = practicePool();
  const weak = Object.entries(S.weak).filter(([k, v]) => v > 0 && byKey[k]).sort((a, b) => b[1] - a[1]).map(([k]) => byKey[k]);
  const chosen = uniq([...weak.slice(0, 6), ...shuffle(pool)]).slice(0, 8);
  const types = ['select', 'reverse', 'type', 'listen', 'build_en', 'build_sa'];
  return shuffle(chosen.map((it) => makeEx(pick(types), it)));
}

/* ---------------- lesson flow ---------------- */
function startLesson(ui, practice = false) {
  tickState();
  if (!practice && S.hearts <= 0) { view = 'nohearts'; return render(); }
  const queue = practice ? buildPractice() : buildLesson(ui);
  L = { ui, practice, queue, total: queue.length, correct: 0, mistakes: 0, firstTry: 0, phase: 'answer', cur: null, sel: null, tiles: [], matched: [], mSel: null, missed: new Set() };
  nextEx();
}

function nextEx() {
  if (!L.queue.length) return finish();
  L.cur = L.queue.shift();
  L.phase = 'answer'; L.sel = null; L.tiles = []; L.matched = []; L.mSel = null; L.mBad = null; L.typed = '';
  L.isNew = !!(L.cur.it && L.cur.type === 'select' && !S.seen[L.cur.it.key]);
  if (L.cur.it) S.seen[L.cur.it.key] = 1;
  if (L.cur.type === 'match') {
    L.cur.left = shuffle(L.cur.items); L.cur.right = shuffle(L.cur.items);
  }
  view = 'lesson';
  render();
  const ex = L.cur;
  if (ex.type === 'listen' || (ex.type === 'select' && ex.it.unit.kind !== 'sentences')) {
    setTimeout(() => { if (L && L.cur === ex) speak(ex.it.sa); }, 250);
  }
  const ta = $('.type-in'); if (ta) ta.focus();
}

function canCheck() {
  const ex = L.cur;
  if (ex.type === 'type') return L.typed.trim().length > 0;
  if (ex.type.startsWith('build')) return L.tiles.length > 0;
  if (ex.type === 'match') return false;
  return L.sel !== null;
}

function check() {
  if (L.phase !== 'answer' || !canCheck()) return;
  const ex = L.cur;
  let ok = false;
  if (ex.type === 'type') ok = normTr(L.typed) === normTr(ex.answer);
  else if (ex.type === 'build_en') {
    const said = normEn(L.tiles.map((id) => ex.bank[id].w).join(' '));
    ok = [ex.it.en, ...(ex.it.alt || [])].some((a) => normEn(a) === said);
  } else if (ex.type === 'build_sa') {
    // Sanskrit word order is free, so any order of the right words counts.
    const said = L.tiles.map((id) => ex.bank[id].w).sort().join(' ');
    ok = said === ex.words.slice().sort().join(' ');
  } else ok = L.sel === ex.answer;
  grade(ok);
}

function grade(ok) {
  const ex = L.cur;
  const key = ex.it && ex.it.key;
  L.phase = ok ? 'right' : 'wrong';
  if (ok) {
    L.correct++;
    if (key) { S.weak[key] = Math.max(0, (S.weak[key] || 0) - 1); if (!L.missed.has(ex)) L.firstTry++; }
    else L.firstTry++;
    sfx.right();
  } else {
    L.mistakes++;
    if (key) S.weak[key] = (S.weak[key] || 0) + 2;
    const again = ex.type === 'match' ? ex : makeEx(ex.type, ex.it);
    L.missed.add(again);
    L.queue.push(again);
    if (!L.practice) {
      if (S.hearts === MAX_HEARTS) S.heartsTs = Date.now();
      S.hearts = Math.max(0, S.hearts - 1);
    }
    sfx.wrong();
  }
  Store.save();
  render();
  if (!ok) { const body = $('.lesson-body'); if (body) body.classList.add('shake'); }
}

function cont() {
  if (!L.practice && S.hearts <= 0) { L = null; view = 'nohearts'; return render(); }
  nextEx();
}

function finish() {
  const total = L.correct + L.mistakes;
  const acc = total ? Math.round((L.correct / total) * 100) : 100;
  let xp = L.practice ? 8 : 10;
  if (L.mistakes === 0) xp += 5;
  const today = dayStr();
  if (S.lastActive !== today) {
    S.streak = S.lastActive === yesterday() ? S.streak + 1 : 1;
    S.lastActive = today;
  }
  S.bestStreak = Math.max(S.bestStreak || 0, S.streak);
  const goalBefore = S.dailyXp >= S.dailyGoal;
  S.xp += xp; S.dailyXp += xp; S.lessons++;
  let levelUp = false;
  if (L.practice) S.hearts = Math.min(MAX_HEARTS, S.hearts + 1);
  else {
    const u = COURSE[L.ui];
    if (level(u) < MAX_LEVEL) { S.units[u.id] = level(u) + 1; levelUp = true; }
  }
  L.result = { xp, acc, goalHit: !goalBefore && S.dailyXp >= S.dailyGoal, levelUp };
  Store.save();
  sfx.done();
  view = 'result';
  render();
  confetti();
}

function confetti() {
  const c = document.createElement('div'); c.className = 'confetti';
  const colors = ['#ff9600', '#58cc02', '#1cb0f6', '#ffc800', '#ce82ff', '#ff4b4b'];
  for (let i = 0; i < 40; i++) {
    const p = document.createElement('i');
    p.style.left = Math.random() * 100 + '%'; p.style.background = pick(colors);
    p.style.animationDelay = Math.random() * 0.5 + 's'; p.style.animationDuration = 1.2 + Math.random() + 's';
    c.appendChild(p);
  }
  document.body.appendChild(c); setTimeout(() => c.remove(), 3000);
}

/* ---------------- rendering ---------------- */
function render() {
  tickState();
  const app = $('#app');
  if (view === 'lesson') app.innerHTML = vLesson();
  else if (view === 'result') app.innerHTML = vResult();
  else if (view === 'nohearts') app.innerHTML = vNoHearts();
  else app.innerHTML = vTop() + `<main class="scroll">${({ learn: vLearn, practice: vPractice, letters: vLetters, profile: vProfile })[view]()}</main>` + vTabs();
  const open = $('.pop'); if (open) open.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function streakAlive() { return S.lastActive === dayStr() || S.lastActive === yesterday(); }

function vTop() {
  return `<header class="topbar">
    <div class="brand"><img src="icons/icon48.png" alt=""><span class="deva">संस्कृतम्</span></div>
    <div class="stats">
      <span class="stat fire ${S.lastActive === dayStr() ? '' : 'off'}" title="Day streak">🔥 ${streakAlive() ? S.streak : 0}</span>
      <span class="stat xp" title="Total XP">⚡ ${S.xp}</span>
      <span class="stat heart" title="Hearts">❤️ ${S.hearts}</span>
    </div></header>`;
}

function vTabs() {
  const t = [['learn', '🏠', 'Learn'], ['practice', '💪', 'Practice'], ['letters', 'अ', 'Letters'], ['profile', '👤', 'Profile']];
  return `<nav class="tabs">${t.map(([id, ico, label]) =>
    `<button class="tab ${view === id ? 'on' : ''}" data-act="nav" data-v="${id}"><span class="ico ${ico === 'अ' ? 'deva' : ''}">${ico}</span>${label}</button>`).join('')}</nav>`;
}

function vGoal() {
  const pct = Math.min(100, Math.round((S.dailyXp / S.dailyGoal) * 100));
  return `<div class="card goal"><div class="chest">${pct >= 100 ? '🏆' : '🎯'}</div><div class="meta">
    <div class="label"><span>Daily goal</span><span>${S.dailyXp} / ${S.dailyGoal} XP</span></div>
    <div class="bar"><i style="width:${pct}%"></i></div></div></div>`;
}

function vLearn() {
  const offsets = [0, 44, 64, 44, 0, -44, -64, -44];
  const current = COURSE.findIndex((u, i) => unlocked(i) && level(u) === 0);
  let html = vGoal();
  let lastSection = null, sIdx = 0;
  html += COURSE.map((u, i) => {
    let head = '';
    if (u.section !== lastSection) {
      lastSection = u.section; sIdx++;
      head = `${lastSection === COURSE[0].section ? '' : '</div>'}<div class="section s${sIdx}">Section ${sIdx}<small>${esc(u.section)}</small></div><div class="path">`;
    }
    const lv = level(u), open = unlocked(i);
    const cls = !open ? 'locked' : lv >= MAX_LEVEL ? 'done' : '';
    const crowns = open ? '★'.repeat(lv) + '☆'.repeat(MAX_LEVEL - lv) : '';
    const pct = (lv / MAX_LEVEL) * 100;
    const ring = open && lv < MAX_LEVEL && lv > 0 ? `<span class="ring" style="background:conic-gradient(#ffc800 ${pct}%, #e5e5e5 0);-webkit-mask:radial-gradient(circle, transparent 41px, #000 42px);mask:radial-gradient(circle, transparent 41px, #000 42px)"></span>` : '';
    const isDeva = /[ऀ-ॿ]/.test(u.icon);
    let pop = '';
    if (openUnit === i) {
      if (!open) pop = `<div class="pop locked"><h3>${esc(u.title)}</h3><p>Finish “${esc(COURSE[i - 1].title)}” to unlock this unit.</p></div>`;
      else pop = `<div class="pop ${lv >= MAX_LEVEL ? 'done' : ''}"><h3>${esc(u.title)}</h3>
        <p>${esc(u.subtitle)} · ${lv >= MAX_LEVEL ? 'Mastered! Replay for XP' : `Level ${lv + 1} of ${MAX_LEVEL}`}</p>
        <button class="btn" data-act="start" data-u="${i}">${lv === 0 ? 'Start' : lv >= MAX_LEVEL ? 'Practice +10 XP' : 'Continue'}</button></div>`;
    }
    return `${head}<div class="node-wrap ${i === current && openUnit !== i ? 'cur' : ''}" style="transform:translateX(${offsets[i % offsets.length]}px)">
      ${i === current && openUnit !== i ? '<div class="bubble">START</div>' : ''}
      <button class="node ${cls} ${isDeva ? 'deva' : ''}" data-act="unit" data-u="${i}">${ring}${open ? esc(u.icon) : '🔒'}</button>
      <div class="crowns">${crowns}</div>
      <div class="node-title ${open ? '' : 'locked'}">${esc(u.title)}</div>${pop}</div>`;
  }).join('') + '</div>';
  return html;
}

function vPractice() {
  const pool = practicePool();
  const weakN = Object.entries(S.weak).filter(([k, v]) => v > 0 && byKey[k] && level(byKey[k].unit) > 0).length;
  const mins = S.hearts < MAX_HEARTS ? Math.ceil((HEART_MS - (Date.now() - S.heartsTs)) / 60000) : 0;
  return `<div class="h2">Practice</div>
    <div class="card"><div style="font-size:32px">💪</div>
      <p style="margin:6px 0 12px"><b>Strengthen weak words.</b><br><span class="muted">${pool.length ? `${weakN} item${weakN === 1 ? ' needs' : 's need'} review. Mistakes here never cost hearts, and finishing earns one back.` : 'Complete your first unit to unlock practice.'}</span></p>
      <button class="btn blue" data-act="practice" ${pool.length ? '' : 'disabled'}>Start practice</button></div>
    <div class="card"><div class="row"><span>❤️ Hearts</span><b>${S.hearts} / ${MAX_HEARTS}</b></div>
      <div class="row"><span>Next heart</span><b>${S.hearts >= MAX_HEARTS ? 'Full' : `in ${mins} min`}</b></div></div>`;
}

function vLetters() {
  const groups = COURSE.filter((u) => u.kind === 'letters');
  return `<div class="h2">Devanagari <span class="deva" style="color:var(--saffron)">वर्णमाला</span></div>
    <p class="muted" style="margin:-6px 0 12px">Tap a letter to hear it${VOICE ? '' : ' (install a Hindi or Sanskrit voice in your OS to enable audio)'}.</p>
    ${groups.map((u) => `<div class="alpha"><h3>${esc(u.title)} <span class="muted" style="font-weight:700">· ${esc(u.subtitle)}</span></h3>
      <div class="agrid">${u.items.map((it) => `<button class="acell" data-act="say" data-t="${esc(it.sa)}" title="${esc(it.hint)}"><span class="deva">${esc(it.sa)}</span><small>${esc(it.tr)}</small></button>`).join('')}</div></div>`).join('')}`;
}

function vProfile() {
  const mastered = COURSE.filter((u) => level(u) >= MAX_LEVEL).length;
  const goals = [[10, 'Casual'], [20, 'Regular'], [30, 'Serious'], [50, 'Intense']];
  return `<div class="h2">Your progress</div>
    <div class="statgrid">
      <div class="card"><span class="e">🔥</span><div><b>${streakAlive() ? S.streak : 0}</b><small>Day streak</small></div></div>
      <div class="card"><span class="e">⚡</span><div><b>${S.xp}</b><small>Total XP</small></div></div>
      <div class="card"><span class="e">📚</span><div><b>${S.lessons}</b><small>Lessons</small></div></div>
      <div class="card"><span class="e">👑</span><div><b>${mastered}/${COURSE.length}</b><small>Units mastered</small></div></div>
    </div>
    <div class="h2">Settings</div>
    <div class="card">
      <div class="row"><span>Daily goal</span><div class="seg">${goals.map(([g, n]) => `<button class="${S.dailyGoal === g ? 'on' : ''}" data-act="goal" data-g="${g}" title="${n}">${g} XP</button>`).join('')}</div></div>
      <div class="row"><span>Sound effects</span><button class="switch ${S.sound ? 'on' : ''}" data-act="toggle" data-k="sound" aria-label="Sound"></button></div>
      <div class="row"><span>Evening streak reminder</span><button class="switch ${S.reminders ? 'on' : ''}" data-act="toggle" data-k="reminders" aria-label="Reminders"></button></div>
      <div class="row"><span>Pronunciation voice</span><b class="muted">${VOICE ? esc(VOICE.name) : 'None found'}</b></div>
    </div>
    <button class="btn ${resetArmed ? 'red' : 'ghost'}" data-act="reset">${resetArmed ? 'Tap again to erase everything' : 'Reset progress'}</button>`;
}

function vLesson() {
  const ex = L.cur;
  const pct = Math.round((L.correct / L.total) * 100);
  const hearts = L.practice ? '<span class="stat" title="Practice: no hearts lost">💪</span>' : `<span class="stat heart">❤️ ${S.hearts}</span>`;
  const locked = L.phase !== 'answer';
  const isNew = L.isNew;
  let body = '';
  const spk = (t, cls = '') => (VOICE ? `<button class="speak ${cls}" data-act="say" data-t="${esc(t)}" title="Listen">🔊</button>` : '');
  const kindWord = ex.it && ex.it.unit.kind === 'letters' ? 'letter' : 'Sanskrit';

  const optClass = (o) => {
    if (!locked) return L.sel === o ? 'sel' : '';
    if (o === ex.answer) return 'right';
    if (o === L.sel) return 'wrong';
    return '';
  };

  if (ex.type === 'select') {
    const isLetter = ex.it.unit.kind === 'letters';
    body = `${isNew ? '<div class="new-badge">✨ New ' + (isLetter ? 'letter' : 'word') + '</div>' : ''}
      <div class="prompt">${isLetter ? 'Which sound does this letter make?' : ex.it.unit.kind === 'sentences' ? 'What does this sentence mean?' : 'What does this mean?'}</div>
      <div class="qcard">${spk(ex.it.sa)}<span class="deva ${ex.it.sa.length > 6 ? 'mid' : 'big'}">${esc(ex.it.sa)}</span></div>
      <div class="options ${isLetter ? 'grid2' : ''}">${ex.options.map((o, i) => `<button class="opt ${optClass(o)}" data-act="opt" data-i="${i}" ${locked ? 'disabled' : ''}><kbd>${i + 1}</kbd>${esc(o)}</button>`).join('')}</div>`;
  } else if (ex.type === 'reverse' || ex.type === 'listen') {
    const head = ex.type === 'listen'
      ? `<div class="prompt">What do you hear?</div><div class="qcard">${spk(ex.it.sa, 'huge')}</div>`
      : `<div class="prompt">Select the ${kindWord} for “${esc(meaning(ex.it))}”</div>`;
    body = `${head}<div class="options grid2">${ex.options.map((o, i) => `<button class="opt deva-opt ${optClass(o)}" data-act="opt" data-i="${i}" ${locked ? 'disabled' : ''} ${o.length > 6 ? 'style="font-size:19px"' : ''}><kbd>${i + 1}</kbd>${esc(o)}</button>`).join('')}</div>`;
  } else if (ex.type === 'type') {
    body = `<div class="prompt">Write this in Roman letters</div>
      <div class="qcard">${spk(ex.it.sa)}<span class="deva ${ex.it.sa.length > 6 ? 'mid' : 'big'}">${esc(ex.it.sa)}</span></div>
      <textarea class="type-in" placeholder="Type the transliteration…" ${locked ? 'disabled' : ''} spellcheck="false">${esc(L.typed)}</textarea>
      <div class="note">Diacritics are optional: “aa” or “a” for ā, “sh” or “s” for ś/ṣ.</div>`;
  } else if (ex.type === 'match') {
    const cell = (it, side) => {
      const done = L.matched.includes(it.key);
      const sel = L.mSel && L.mSel.side === side && L.mSel.key === it.key;
      const bad = L.mBad && L.mBad.includes(side + it.key);
      return `<button class="opt ${side === 'l' ? 'deva-opt' : ''} ${done ? 'gone' : sel ? 'sel' : bad ? 'wrong' : ''}" data-act="m" data-s="${side}" data-k="${it.key}">${esc(side === 'l' ? it.sa : meaning(it))}</button>`;
    };
    body = `<div class="prompt">Tap the matching pairs</div>
      <div class="match"><div class="col">${ex.left.map((it) => cell(it, 'l')).join('')}</div><div class="col">${ex.right.map((it) => cell(it, 'r')).join('')}</div></div>`;
  } else {
    const toSa = ex.type === 'build_sa';
    body = `<div class="prompt">${toSa ? 'Write this in Sanskrit' : 'Translate this sentence'}</div>
      <div class="qcard">${toSa ? '' : spk(ex.it.sa)}<span class="${toSa ? 'en' : 'deva mid'}">${esc(toSa ? ex.it.en : ex.it.sa)}${toSa ? '' : `<span class="sub">${esc(ex.it.tr)}</span>`}</span></div>
      <div class="answer-line">${L.tiles.map((id) => `<button class="tile ${toSa ? 'deva' : ''}" data-act="untile" data-id="${id}" ${locked ? 'disabled' : ''}>${esc(ex.bank[id].w)}</button>`).join('')}</div>
      <div class="bank">${ex.bank.map((t) => `<button class="tile ${toSa ? 'deva' : ''} ${L.tiles.includes(t.id) ? 'used' : ''}" data-act="tile" data-id="${t.id}" ${locked ? 'disabled' : ''}>${esc(t.w)}</button>`).join('')}</div>`;
  }

  let foot;
  if (L.phase === 'answer') {
    foot = ex.type === 'match' ? '' :
      `<div class="foot"><button class="btn" data-act="check" ${canCheck() ? '' : 'disabled'}>Check</button></div>`;
  } else {
    const ok = L.phase === 'right';
    const it = ex.it;
    let detail = '';
    if (it) {
      if (it.unit.kind === 'letters') detail = `<span class="deva">${esc(it.sa)}</span> = <b>${esc(it.tr)}</b> · ${esc(it.hint)}`;
      else if (ex.type === 'build_sa') detail = `<span class="deva">${esc(it.sa)}</span>${ok ? ' · word order is free in Sanskrit!' : ''}`;
      else detail = `<span class="deva">${esc(it.sa)}</span> (${esc(it.tr)}) = ${esc(it.en)}`;
    }
    const praise = pick(['Excellent!', 'Great job!', 'Nicely done!', 'साधु! (Well done!)', 'Correct!']);
    foot = `<div class="foot ${ok ? 'ok' : 'bad'}"><div class="fb"><div class="icon">${ok ? '✔️' : '✖️'}</div><div>
      <h4>${ok ? praise : 'Correct answer:'}</h4><p>${detail || (ok ? 'All pairs matched.' : '')}</p></div></div>
      <button class="btn ${ok ? '' : 'red'}" data-act="cont">Continue</button></div>`;
  }

  return `<div class="lesson-top"><button class="x" data-act="quit" title="Quit lesson">✕</button>
      <div class="bar"><i style="width:${pct}%"></i></div>${hearts}</div>
    <div class="lesson-body">${body}</div>${foot}`;
}

function vResult() {
  const r = L.result;
  const u = COURSE[L.ui];
  return `<div class="center">
    <div class="hero">${r.levelUp && level(u) >= MAX_LEVEL ? '👑' : '🎉'}</div>
    <h1>${L.practice ? 'Practice complete!' : 'Lesson complete!'}</h1>
    <p>${L.practice ? '+1 heart restored ❤️' : r.levelUp ? `${esc(u.title)} reached level ${level(u)} of ${MAX_LEVEL}` : `${esc(u.title)} reviewed`}${r.goalHit ? ' · Daily goal reached! 🏆' : ''}</p>
    <div class="tiles3">
      <div class="tile3"><b>Total XP</b><span>⚡ ${r.xp}</span></div>
      <div class="tile3 g"><b>Accuracy</b><span>🎯 ${r.acc}%</span></div>
      <div class="tile3 o"><b>Streak</b><span>🔥 ${S.streak}</span></div>
    </div>
    <div class="stack"><button class="btn" data-act="home">Continue</button></div></div>`;
}

function vNoHearts() {
  const mins = Math.ceil((HEART_MS - (Date.now() - S.heartsTs)) / 60000);
  const canPractice = practicePool().length > 0;
  return `<div class="center"><div class="hero">💔</div><h1 class="red">You ran out of hearts</h1>
    <p>Your next heart refills in ${mins} min. Practice earns one back right away.</p>
    <div class="stack">${canPractice ? '<button class="btn blue" data-act="practice">Practice to earn a heart</button>' : ''}
    <button class="btn ghost" data-act="home">Back to path</button></div></div>`;
}

/* ---------------- events ---------------- */
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  if (act !== 'reset') resetArmed = false;
  switch (act) {
    case 'nav': view = el.dataset.v; openUnit = null; render(); break;
    case 'unit': { const i = +el.dataset.u; openUnit = openUnit === i ? null : i; render(); break; }
    case 'start': openUnit = null; startLesson(+el.dataset.u); break;
    case 'practice': startLesson(null, true); break;
    case 'home': L = null; view = 'learn'; render(); break;
    case 'quit': L = null; view = 'learn'; Store.save(); render(); break;
    case 'say': speak(el.dataset.t); break;
    case 'opt': if (L.phase === 'answer') { L.sel = L.cur.options[+el.dataset.i]; render(); if (L.cur.type !== 'listen') speakIfDeva(L.sel); } break;
    case 'check': check(); break;
    case 'cont': cont(); break;
    case 'tile': if (L.phase === 'answer') { L.tiles.push(+el.dataset.id); render(); } break;
    case 'untile': if (L.phase === 'answer') { L.tiles = L.tiles.filter((id) => id !== +el.dataset.id); render(); } break;
    case 'm': matchTap(el.dataset.s, el.dataset.k); break;
    case 'goal': S.dailyGoal = +el.dataset.g; Store.save(); render(); break;
    case 'toggle': S[el.dataset.k] = !S[el.dataset.k]; Store.save(); render(); break;
    case 'reset':
      if (!resetArmed) { resetArmed = true; render(); break; }
      resetArmed = false; S = defaults(); Store.save(); view = 'learn'; render(); break;
  }
});

function speakIfDeva(t) { if (/[ऀ-ॿ]/.test(t)) speak(t); }

function matchTap(side, key) {
  if (L.phase !== 'answer' || L.matched.includes(key)) return;
  L.mBad = null;
  if (side === 'l') speak(byKey[key].sa);
  if (!L.mSel || L.mSel.side === side) { L.mSel = { side, key }; return render(); }
  if (L.mSel.key === key) {
    L.matched.push(key); L.mSel = null;
    tones([700], 0.06);
    if (L.matched.length === L.cur.items.length) return grade(true);
  } else {
    L.mBad = ['l' + (side === 'l' ? key : L.mSel.key), 'r' + (side === 'r' ? key : L.mSel.key)];
    L.mSel = null;
    tones([200], 0.12);
    setTimeout(() => { if (L && L.mBad) { L.mBad = null; render(); } }, 450);
  }
  render();
}

document.addEventListener('input', (e) => {
  if (e.target.classList.contains('type-in') && L) {
    L.typed = e.target.value;
    const b = document.querySelector('[data-act="check"]');
    if (b) b.disabled = !canCheck();
  }
});

document.addEventListener('keydown', (e) => {
  if (view !== 'lesson' || !L) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    if (L.phase === 'answer') check(); else cont();
    return;
  }
  if (L.phase === 'answer' && L.cur.options && /^[1-9]$/.test(e.key) && document.activeElement.tagName !== 'TEXTAREA') {
    const o = L.cur.options[+e.key - 1];
    if (o !== undefined) { L.sel = o; render(); if (L.cur.type !== 'listen') speakIfDeva(o); }
  }
});

/* ---------------- boot ---------------- */
(async () => {
  S = await Store.load();
  tickState();
  render();
})();
