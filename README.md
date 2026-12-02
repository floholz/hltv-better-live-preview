# HLTV Live Preview

Chrome extension that adds live map scores to the matchup popups on hltv.org
(the panel that opens when you click a match in an event's Swiss/bracket view).

HLTV only shows the "Maps" section once a match has a result. For live matches
this extension:

1. fetches the match page and reads the finished map scores and map list,
2. subscribes to HLTV's scorebot socket for the current map's round score,
3. puts a "Maps" section into the popup, styled with HLTV's own classes, with
   the live map marked by a pulsing red dot, and swaps "VS" for the series score.

On a live match page itself, the map box for the live map at the top (which
HLTV only updates every half) is kept in sync with the scorebot and gets the
same red live dot.

Whether a map is finished is decided by the CS2 win condition (13 in
regulation, overtime in blocks of 3), not by "has a number": HLTV writes
partial halftime scores into the map boxes.

While the popup is open, the match page is re-fetched every 30 s, and again
whenever the scorebot switches maps. The socket closes 10 s after the popup
is gone.

## Install

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** → select this folder

## Files

- `manifest.json` – MV3 manifest, content script on `hltv.org`
- `content.js` – popup detection, match page parsing, scorebot client, rendering
- `content.css` – live row / pending / pulse styles
