#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as alerts from "./src/index.js";
import * as feeds from "./src/feeds.js";

const HELP = `Bloom 21, automated alerts

  node cli.js src/sample.json              check once, print the full result
  node cli.js < input.json              the same, from standard input
  node cli.js watch config.json         keep checking, print each new alert
  node cli.js watch config.json --once  one check, for cron or Task Scheduler

watch sends alerts on when these are set in the environment:
  BLOOM_TELEGRAM_TOKEN and BLOOM_TELEGRAM_CHAT   a Telegram bot and chat
  BLOOM_WEBHOOK                                  a URL that receives JSON
  BLOOM_FEED_TOKEN                               sent to your feeds as a Bearer token`;

const log = (text) => process.stderr.write(text + "\n");

async function post(url, body) {
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch (error) {
    // The address can hold a secret, so it stays out of the message.
    throw new Error(
      "could not connect (" + (error.cause?.code || error.name) + ")",
    );
  }
  if (!response.ok) throw new Error("answered with error " + response.status);
}
const line = (r) =>
  (r.urgent ? "[URGENT] " : "") +
  [r.title, r.message].filter(Boolean).join("\n") +
  "\n" +
  [r.source, r.at].filter(Boolean).join(" · ") +
  (r.url ? "\n" + r.url : "");

export function channels(env) {
  const list = [];
  if (env.BLOOM_TELEGRAM_TOKEN && env.BLOOM_TELEGRAM_CHAT) {
    const host = env.BLOOM_TELEGRAM_API || "https://api.telegram.org";
    list.push({
      name: "Telegram",
      send: (r) =>
        post(host + "/bot" + env.BLOOM_TELEGRAM_TOKEN + "/sendMessage", {
          chat_id: env.BLOOM_TELEGRAM_CHAT,
          text: line(r).slice(0, 4000),
        }),
    });
  }
  if (env.BLOOM_WEBHOOK)
    list.push({ name: "Webhook", send: (r) => post(env.BLOOM_WEBHOOK, r) });
  return list;
}

// Write beside the file, then rename, so a power cut cannot leave half a file.
function save(file, value) {
  fs.writeFileSync(file + ".tmp", JSON.stringify(value));
  fs.renameSync(file + ".tmp", file);
}

async function load(source, kind, now, base) {
  if (!source) return [];
  if (/^https?:/.test(source))
    return (
      await feeds.fetchFeed(source, {
        kind,
        now,
        token: process.env.BLOOM_FEED_TOKEN,
      })
    ).records;
  const text = fs.readFileSync(path.resolve(base, source), "utf8");
  return feeds.parseFeed(text, { kind, now }).records;
}

export async function check(config, base, memory, outlets, now = new Date()) {
  const stamp = now.toISOString();
  const input = {
    ...config,
    now: stamp,
    state: memory.state,
    seen: memory.seen,
  };
  for (const kind of ["quotes", "news", "events", "instruments"])
    input[kind] = Array.isArray(config[kind])
      ? config[kind]
      : await load(config.feeds?.[kind], kind, stamp, base);
  const result = alerts.run(input);
  memory.state = result.state;
  memory.seen = result.seen.slice(-20000);
  for (const r of result.records.toReversed()) {
    console.log(JSON.stringify(r));
    for (const o of outlets) memory.queue.push({ to: o.name, record: r });
  }
  const quiet = alerts.inQuietHours(now.getTime(), config.quiet);
  const waiting = [];
  const down = new Set();
  for (const item of memory.queue) {
    const outlet = outlets.find((o) => o.name === item.to);
    if (!outlet) continue;
    if ((quiet && !item.record.urgent) || down.has(item.to)) {
      waiting.push(item);
      continue;
    }
    try {
      await outlet.send(item.record);
    } catch (error) {
      log(item.to + " " + error.message + ". Will try again.");
      down.add(item.to);
      waiting.push(item);
    }
  }
  memory.queue = waiting.slice(-500);
  for (const s of result.stale)
    log("Price for " + s.instrument + " is " + s.minutes + " minutes old.");
  for (const u of result.unavailable)
    log("Rule " + u.rule + ", " + u.instrument + ": " + u.reason + ".");
  return result;
}

async function watch(file, once) {
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  const base = path.dirname(path.resolve(file));
  const every = config.everySeconds ?? 60;
  if (!(every >= 5)) throw new TypeError("everySeconds must be 5 or more");
  const memoryFile = path.resolve(base, config.memory || "alerts-memory.json");
  const memory = { state: {}, seen: [], queue: [] };
  if (fs.existsSync(memoryFile))
    Object.assign(memory, JSON.parse(fs.readFileSync(memoryFile, "utf8")));
  const outlets = channels(process.env);
  if (!once)
    log(
      "Checking every " +
        every +
        " seconds. Sending to: " +
        (outlets.map((o) => o.name).join(", ") || "this screen only") +
        ". Ctrl+C stops.",
    );
  for (;;) {
    try {
      await check(config, base, memory, outlets);
      save(memoryFile, memory);
    } catch (error) {
      if (once || /^Rule "|^Two rules/.test(error.message)) throw error;
      log("This check failed: " + error.message);
    }
    if (once) return;
    await new Promise((done) => setTimeout(done, every * 1000));
  }
}

async function main(args) {
  if (args.includes("--help") || args.includes("-h")) return console.log(HELP);
  if (args[0] === "watch") {
    if (!args[1])
      throw new TypeError(
        "Name the config file, for example watch.example.json",
      );
    return watch(args[1], args.includes("--once"));
  }
  const input = JSON.parse(fs.readFileSync(args[0] || 0, "utf8"));
  console.log(JSON.stringify(alerts.run(input), null, 2));
}

if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main(process.argv.slice(2)).catch((error) => {
    log(error.message);
    process.exitCode = 1;
  });
