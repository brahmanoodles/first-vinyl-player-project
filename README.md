# Vinyl Player 🎶
A retro record-player web project built during my first week of learning HTML, CSS, and JavaScript.

- Custom turntable animation
- **Synced with Spotify:** whatever you play on Spotify (phone, laptop, speaker) shows up on the turntable
  - The record and sleeve change to the song's album art
  - The vinyl is tinted to match the cover's colours
  - Old record lifts off, new one drops on when the song changes
  - Spins while playing, stops when you pause
- Play / Pause / Skip controls (skip and remote control need Spotify Premium)
- 33⅓ / 45 speed switch

## Setup

1. Go to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and create an app.
   - Pick **Web API** when it asks which APIs you'll use.
   - Add a **Redirect URI**: your site's address with the trailing slash, e.g. `https://first-vinyl-player-project.vercel.app/`.
     The page shows the exact value to copy under the "Connect Spotify" button.
   - For local testing use `http://127.0.0.1:PORT/` (Spotify doesn't accept `localhost`).
2. Copy the app's **Client ID** into `config.js`.
3. Push to GitHub - Vercel redeploys automatically.
4. Open the site, click **Connect Spotify**, and start a song in Spotify.

Apps in Spotify's Personal tier need the app owner to have Spotify Premium, and only a few people can sign in.
Anyone else who wants to use it has to be added under **User Management** in the app's settings.

`privacy.html` has the terms and privacy policy that Spotify requires apps to show users.

**Built with love and vibes.**
