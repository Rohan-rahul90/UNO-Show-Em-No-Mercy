# UNO! Show 'Em No Mercy — Live Online Multiplayer

Alag-alag phones par doston ke saath live **UNO!™ Mobile style** (Classic + Show 'Em No Mercy + 2v2 + 4-Digit Room Code) khelne ke liye ready-to-host server + game website.

---

## Option 1: Free Online Hosting (Render.com — 2 Minutes, Kahin Se Bhi Khelo)

1. Is folder ki saari files ko apne **GitHub** repo mein upload karo.
2. [render.com](https://render.com) par free account banao -> **New +** -> **Web Service**.
3. Apna GitHub repo select karo:
   - **Runtime:** `Node`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Plan:** `Free`
4. **Create Web Service** dabao. 1–2 minute mein tumhe ek live link milega (jaise `https://uno-no-mercy-xxxx.onrender.com`).
5. Woh link apne doston ko WhatsApp par bhejo!
   - Ek dost **Online Room -> Create Room** dabaye -> **4-digit Room Code** milega.
   - Baaki dost apne phone par link khol kar **Join Room** mein woh 4-digit code daalein aur live khelna shuru karein!

---

## Option 2: Local Wi-Fi Par Khelo (Zero Hosting Needed)

1. Apne laptop/PC par [Node.js](https://nodejs.org) (v18+) install hona chahiye.
2. Terminal mein is folder ke andar jao aur run karo:
   ```bash
   npm install
   npm start
   ```
3. Server port `3000` par chalega. Apne PC ka local IP address dekho (jaise `192.168.1.5`) aur same Wi-Fi par sabhi phones ke browser mein kholo:
   `http://192.168.1.5:3000`

---

## Included Game Features
- **Live 4-Digit Online Rooms** (2 to 6 players, real-time Socket.IO sync)
- **Bot Fill:** Kam dost hon toh host khali seats par Smart AI Bots add kar sakta hai
- **UNO!™ Mobile Style Table:** Circular seat layout, animated turn timer ring (auto-play on timeout), quick-chat & emoji bubbles, UNO! call & catch penalty
- **Modes & House Rules:** Show 'Em No Mercy (168 cards) ya Classic UNO (108 cards), 2v2 Partner Mode, Stacking (+2/+4/+6/+10), 7's Swap & 0's Pass, 25-Card Mercy Knockout
