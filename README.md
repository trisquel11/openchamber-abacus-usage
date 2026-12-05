# <img src="assets/logo.svg" width="32" height="32" align="top" alt=""> Abacus.AI Usage for OpenChamber

Shows how many Abacus.AI credits you have left, right in OpenChamber's
**Usage** panel, next to the built-in providers:

```
Abacus.AI
  Renewal                  Mon, Dec 28, 07:15
  Credits left             13.5K / 20.8K
  Used                     35%
```

- **Renewal** — when your monthly credits renew.
- **Credits left** — credits left / credits granted this cycle.
- **Used** — share of this cycle's credits already spent. It turns amber from
  50% and red from 80%, like the built-in cards.

Abacus.AI bills in **compute credits**, not tokens, so credits are what is
shown.

## Install

Requirements:

- OpenChamber 2.6 or newer.
- The `abacus` provider set up in OpenCode with your Abacus.AI API key
  (**Settings → Providers**, or `opencode auth login`). The extension uses that
  key; it never asks for one.

Go to **Settings → Extensions**, paste the following URL and choose **Add**:

```
https://github.com/trisquel11/openchamber-abacus-usage.git
```

Then allow the local service and the `abacus` usage provider. The
**Abacus.AI** card appears in **Settings → Usage**, after the built-in
providers. Tick **Show in Work Status** to also see it in the side panel and
the header.

## How it works

On each usage refresh OpenChamber starts the extension's small local service
and hands it the key OpenCode holds for `abacus`, and nothing else. The service
reads `GET https://routellm.abacus.ai/v1/account` and returns the three rows.

A refused key, an account that has to pay, a timeout or an unexpected answer
show as an error on the card.

## Language

Row names are translated automatically, following your system's language; you
do not configure anything.

The extension ships its own translations of **Renewal**, **Credits left** and
**Used** for 12 widely spoken languages: English, Spanish, German, French, Portuguese,
Italian, Chinese (simplified), Japanese, Korean, Hindi, Arabic and Russian.

Any other language falls back to OpenChamber's own translations, which read
more generically:

| Language | Rows |
|---|---|
| Listed above | Renewal · Credits left · Used (in that language) |
| Any other | Monthly · Credits · Usage (translated by OpenChamber) |

Want to add a language, or improve a translation? Add or edit a line in
`ROW_NAMES` in `service/main.js`.

## Time zone

The renewal date (the **Renewal** row) uses your system's time zone and
language, and is shown in 24-hour time. OpenChamber starts the extension with
those settings, so there is nothing to set up.

## Development

Plain Node, no dependencies, no build step.

```bash
node test/smoke.mjs
```

The test runs the service against a fake Abacus account and checks a normal
read, a refused key, a missing key and a malformed request.

The Abacus.AI mark comes from Abacus.AI's
[abacusai-bot](https://github.com/abacusai/abacusai-bot) (MIT, © 2026
Abacus.AI, Inc.). `assets/logo.svg` is the original, used in this README.
`assets/icon.svg` is the same mark without its background: OpenChamber tints
extension icons with the text colour, so the card shows it as a single-colour
silhouette.

## License

MIT
