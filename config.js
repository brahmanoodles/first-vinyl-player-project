// Spotify settings for the vinyl player.
//
// 1. Go to https://developer.spotify.com/dashboard and create an app.
//    - Tick "Web API" when it asks which APIs you'll use.
// 2. In the app's settings, add your site's address as a Redirect URI,
//    exactly as the player shows it on the page (e.g. https://your-site.vercel.app/).
// 3. Copy the app's Client ID and paste it below.
//
// The Client ID is not a secret, so it's fine to commit this file.
// Never put your Client SECRET here - this app doesn't need it.

window.VINYL_CONFIG = {
  SPOTIFY_CLIENT_ID: '',

  // Leave empty to use the page's own address. Only set this if Spotify
  // complains that the redirect URI doesn't match.
  REDIRECT_URI: '',
};
