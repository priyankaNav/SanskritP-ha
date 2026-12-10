// Service worker: streak badge on the toolbar icon + an evening reminder
// if no lesson has been done today.

const dayStr = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function yesterday() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return dayStr(d);
}

async function getState() {
  return (await chrome.storage.local.get('state')).state || null;
}

async function updateBadge() {
  const s = await getState();
  const today = dayStr();
  const alive = s && (s.lastActive === today || s.lastActive === yesterday());
  const streak = alive ? s.streak || 0 : 0;
  await chrome.action.setBadgeText({ text: streak > 0 ? String(streak) : '' });
  await chrome.action.setBadgeBackgroundColor({ color: s && s.lastActive === today ? '#FF9600' : '#AFAFAF' });
}

async function maybeRemind() {
  const s = await getState();
  if (!s || s.reminders === false) return;
  const today = dayStr();
  if (s.lastActive === today || s.remindedOn === today) return;
  if (new Date().getHours() < 18) return;
  const streakAlive = s.lastActive === yesterday() && s.streak > 0;
  chrome.notifications.create('sanskrit-reminder', {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: streakAlive ? `Keep your ${s.streak}-day streak alive 🔥` : 'Time for a little Sanskrit',
    message: 'A quick lesson takes just 3 minutes. अभ्यासः — practice makes perfect!',
  });
  s.remindedOn = today;
  await chrome.storage.local.set({ state: s });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('tick', { periodInMinutes: 30 });
  updateBadge();
});
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create('tick', { periodInMinutes: 30 });
  updateBadge();
});
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== 'tick') return;
  await updateBadge();
  await maybeRemind();
});
chrome.storage.onChanged.addListener((changes) => {
  if (changes.state) updateBadge();
});
chrome.notifications.onClicked.addListener(() => {
  if (chrome.action.openPopup) chrome.action.openPopup().catch(() => {});
});
