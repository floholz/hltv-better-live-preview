<p align="center"><img src="icons/icon128.png" width="96" alt=""></p>

<h1 align="center">HLTV Better Live Preview</h1>

<p align="center">Live map scores where HLTV doesn't show them.</p>

---

## Features

- **Live scores in match popups.** Clicking a live match in an event's Swiss or
  bracket view on hltv.org opens a popup, which normally shows only lineups.
  The extension adds a **Maps** section with finished map results and the
  current map's round score, which updates as rounds are played. The **VS** in
  the header becomes the series score.
- **Up-to-date live map on match pages.** HLTV only updates the map boxes at
  the top of a match page every half. The extension keeps the live map's score
  current and marks it with a pulsing red dot.

Finished and upcoming matches are left untouched.

## Install

1. Download or clone this repository.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the repository folder.

Works in Chrome and other Chromium browsers (Edge, Brave, Opera, Vivaldi).

## How it works

- Map results come from the match page, which is fetched in the background.
- Live round scores come from HLTV's scorebot, the same feed that drives the
  scoreboard on the match page.
- A map counts as finished only once it meets the CS2 win condition (13 in
  regulation, overtime in blocks of 3). HLTV's partial halftime scores are not
  treated as results.
- Connections open only while a popup or live match page is open. Nothing is
  collected or sent anywhere else.

## Privacy

No tracking, no analytics, no extra permissions. The extension only talks to
hltv.org and HLTV's scorebot.

## Disclaimer

Unofficial fan project, not affiliated with or endorsed by HLTV.org. It relies
on HLTV's page structure and may need an update when the site changes.
