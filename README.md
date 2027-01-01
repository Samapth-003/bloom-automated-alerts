# Bloom Automated Alerts

Function 21. Alerts for Indian markets: price levels, day moves, price bands, volume, 52-week highs and lows, words in news, company events, and index circuit breakers.

## Start

Open the page with Node 22.13 or newer. There is nothing to install.

```sh
node server.js
```

It prints an address such as `http://127.0.0.1:8321/`. The page also works from any static host, such as GitHub Pages, and can be added to a phone's home screen. It opens with sample data about made-up companies.

## Your own data

Bloom includes no exchange feed. Load a file or connect an address you are allowed to use.

- **CSV price list** with columns for symbol and price, and optionally previous close, volume, average volume, 52-week high and low, and upper and lower circuit. A plain symbol is read as NSE.
- **NSE or BSE end-of-day bhavcopy** CSV, as downloaded and unzipped.
- **JSON** lists, or any Bloom v2 view.

Files last until the page closes. Rules, alerts and addresses stay on the device. Keys are never saved.

An address must allow other websites to read it (CORS). When the page is opened through `server.js`, browsers allow only addresses on that same server, so use the watcher below for outside addresses.

## Alerts when the page is closed

A browser page cannot watch prices once it is closed. Run the watcher on a computer that stays on:

```sh
cp watch.example.json my-alerts.json
node cli.js watch my-alerts.json
```

To get the alerts on your phone through Telegram, create a bot with [BotFather](https://t.me/BotFather), send it a message, and set these before starting:

```sh
export BLOOM_TELEGRAM_TOKEN="the token BotFather gives you"
export BLOOM_TELEGRAM_CHAT="your chat number"
```

`BLOOM_WEBHOOK` sends each alert as JSON to an address. `BLOOM_FEED_TOKEN` is sent to your feeds as a Bearer token. A failed send is tried again at the next check. Use `--once` with cron or Task Scheduler.

## Use it in code

```js
import { run } from "./src/index.js";

const result = run({
  quotes, news, events,
  rules: [{ id: "r1", name: "Down 5%", type: "price", conditions: [{ is: "fall_pct", value: 5 }] }],
  now: new Date().toISOString(),
  state, seen, // from the last result
});
```

| Type | Fields |
|---|---|
| `price` | `conditions` (up to you how many), `match` all or any, `repeat` daily, once or always, `cooldownMinutes` |
| `text` | `any`, `all`, `none`: whole words or phrases in any language, `*` at the end for a beginning |
| `event` | `kinds`, `daysBefore` in trading days |
| `breaker` | `instruments`: the index, such as `NSE:NIFTY 50` |

Every rule takes `instruments` and `urgent`. Without `rules`, `run` lists all unseen news and events, filtered by `keyword` and `watch`.

What to expect:

- A price rule fires when it becomes true, not on every price. Prices between two checks are all read.
- When a feed lacks something a rule needs, the result lists it under `unavailable`. Nothing is guessed.
- During market hours, prices older than 15 minutes are listed under `stale`.
- The trading calendar covers 2026 and 2027. Put closures announced later in `calendar.holidays`.
- Circuit-breaker times follow the table on the [NSE site](https://www.nseindia.in/products-services/equity-market-circuit-breakers), read on 1 January 2027.

## Inside Bloom

`bloom.json` describes this function to the Bloom dashboard. The files in `shared/` are unmodified copies from [bloom-infrastructure](https://github.com/Samapth-003/bloom-infrastructure), so this repository runs alone. This tool describes data. It gives no advice to buy or sell.
