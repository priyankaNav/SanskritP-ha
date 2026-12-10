# Saṃskṛtam: Learn Sanskrit (Chrome extension)

A Sanskrit course in the style of Duolingo that runs in the toolbar popup.

## Install (developer mode)
1. Unzip this folder.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the unzipped `sanskrit-ext` folder.
4. Pin the orange **अ** icon and click it to start.

## What's inside
- **10 units in 3 sections:**
  - The Alphabet: vowels and three consonant groups
  - Words: greetings, family, nature, numbers and verbs
  - First Sentences
- **Exercise types:**
  - Multiple choice
  - Reverse choice (pick the Devanagari)
  - Listening
  - Transliteration typing (diacritics optional)
  - Match the pairs
  - Sentence building with word tiles, both English→Sanskrit and Sanskrit→English. Any word order is accepted, because Sanskrit word order is free.
- **Game mechanics:**
  - XP and a daily XP goal
  - Day streaks, shown as a badge on the toolbar icon
  - 5 hearts. A wrong answer costs one heart, and hearts refill at 1 every 30 min.
  - 3 levels per unit. Each unit unlocks the next one.
  - Missed questions come back at the end of the lesson.
- **Practice mode:** works on your weakest items. It never costs hearts, and finishing it earns one back.
- **Letters tab:** the Devanagari chart. Tap a letter to hear it.
- **Evening reminder:** a notification after 6 pm if you haven't practised today. You can turn it off in Profile.
- **Keyboard shortcuts:** `1`–`4` pick an option and `Enter` checks or continues.

## Audio
Pronunciation uses the browser's built-in speech voices. It picks a Sanskrit voice first, then Hindi, then Marathi or Nepali. If none of these is installed, listening exercises are replaced with reading ones automatically. To turn audio on, add a Hindi voice in your OS:
- **macOS:** System Settings → Accessibility → Spoken Content → System voice → Manage Voices → Hindi (Lekha)
- **Windows:** Settings → Time & language → Speech → Add voices

## Adding content
All course content is in `lessons.js`. Add an object to `COURSE` with:
- `kind`: `letters`, `words` or `sentences`
- `items`: a list of `{ sa, tr, en }` (Devanagari, IAST transliteration, English)

Sentences can include `alt` for other accepted English translations.

## Files
- `manifest.json`: Manifest V3, permissions: storage, alarms, notifications
- `popup.html / popup.css / popup.js`: the app
- `background.js`: streak badge and reminder
- `fonts/`: Noto Sans Devanagari (SIL Open Font License), bundled so the script looks the same everywhere

Progress is saved locally with `chrome.storage.local`.
