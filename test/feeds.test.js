import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as feeds from "../src/feeds.js";
import { check, channels } from "../cli.js";
import { run } from "../src/index.js";
const NOW = "2027-01-04T10:00:00.000Z";

test("reads a simple price list with quotes, rupee signs and commas", () => {
  const r = feeds.pricesFromCSV(
    '\uFEFFSymbol,LTP,Prev. Close,Volume,52W High\r\n"M&M","₹3,120.50","3,000",1200,-\r\n\r\n',
    NOW,
  );
  assert.deepEqual(r, [
    {
      uid: "csv-" + Date.parse(NOW) + "-0",
      instrument: "NSE:M&M",
      at: NOW,
      source: { name: "Imported price list" },
      quality: "user",
      price: 3120.5,
      previousClose: 3000,
      dayVolume: 1200,
    },
  ]);
  run({
    rules: [
      { id: "a", type: "price", conditions: [{ is: "rise_pct", value: 4 }] },
    ],
    quotes: r,
  });
});
test("reads an exchange bhavcopy and skips non-equity rows", () => {
  const csv = [
    "TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,ClsPric,LastPric,PrvsClsgPric,TtlTradgVol",
    "2027-01-04,2027-01-04,CM,NSE,STK,1,INE000A01001,SAMPLE,EQ,105,104.5,100,5000",
    "2027-01-04,2027-01-04,CM,NSE,STK,2,INE000A07001,SAMPLE,N1,1000,1000,1000,5",
    "2027-01-04,2027-01-04,CM,NSE,STK,3,INE000A01002,NEWLIST,EQ,50,50,0,5",
  ].join("\n");
  const r = feeds.pricesFromCSV(csv, NOW);
  assert.equal(r.length, 2);
  assert.equal(r[1].previousClose, undefined);
  assert.equal(r[0].at, "2027-01-04T15:30:00+05:30");
  assert.equal(r[0].price, 105);
  assert.equal(r[0].source.name, "NSE bhavcopy");
});
test("a BSE bhavcopy uses scrip codes", () => {
  const csv =
    "TradDt,Src,FinInstrmTp,FinInstrmId,TckrSymb,SctySrs,ClsPric,PrvsClsgPric\n2027-01-04,BSE,STK,500999,SAMPLECO,A,10,9\n";
  assert.equal(feeds.pricesFromCSV(csv, NOW)[0].instrument, "BSE:500999");
});
test("bad files are refused", () => {
  assert.throws(() => feeds.parseFeed(" "), /empty/);
  assert.throws(() => feeds.parseFeed("{oops"), /valid JSON/);
  assert.throws(() => feeds.parseFeed('{"a":1}'), /no list/);
  assert.throws(() => feeds.parseFeed("a,b\n1,2"), /columns/);
  assert.throws(
    () => feeds.parseFeed("symbol,price,previousClose\nA,x,1", { now: NOW }),
    /not a number/,
  );
  assert.throws(() => feeds.parseFeed('a,"b\n1', {}), /unclosed/);
});
test("follows pages and sends the token", async () => {
  const asked = [];
  const fetcher = async (url, o) => {
    asked.push([url, o.headers.Authorization]);
    const offset = +new URL(url).searchParams.get("offset");
    return new Response(
      JSON.stringify({
        records: [{ n: offset }],
        more: offset < 2,
        sample: true,
      }),
    );
  };
  const r = await feeds.fetchFeed("https://feed.test/v2/view?instrument=A", {
    token: "t",
    fetcher,
  });
  assert.deepEqual(r, {
    records: [{ n: 0 }, { n: 1 }, { n: 2 }],
    sample: true,
  });
  assert.equal(asked[2][0], "https://feed.test/v2/view?instrument=A&offset=2");
  assert.equal(asked[0][1], "Bearer t");
  await assert.rejects(
    feeds.fetchFeed("https://f.test", {
      fetcher: async () => new Response('{"records":[],"more":true}'),
    }),
    /empty page/,
  );
  await assert.rejects(
    feeds.fetchFeed("https://f.test", {
      fetcher: async () => new Response("", { status: 503 }),
    }),
    /503/,
  );
});

test("watch sends, retries after a failure, and holds alerts in quiet hours", async (t) => {
  let fail = true;
  const got = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      if (fail) res.statusCode = 500;
      else got.push([req.url, JSON.parse(body)]);
      res.end();
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const outlets = channels({
    BLOOM_TELEGRAM_TOKEN: "TOKEN",
    BLOOM_TELEGRAM_CHAT: "42",
    BLOOM_TELEGRAM_API: "http://127.0.0.1:" + server.address().port,
  });
  const config = {
    rules: [{ id: "a", name: "A", type: "text", any: ["order"] }],
    news: [
      {
        uid: "1",
        instrument: "NSE:X",
        at: NOW,
        source: { name: "Test" },
        title: "Order won",
      },
    ],
    quiet: { from: "22:00", to: "07:00" },
  };
  const memory = { state: {}, seen: [], queue: [] };
  const mute = t.mock.method(console, "log", () => {});
  t.mock.method(process.stderr, "write", () => true);
  const at = (x) => new Date("2027-01-04T" + x + ":00+05:30");
  await check(config, ".", memory, outlets, at("10:00"));
  assert.equal(memory.queue.length, 1);
  fail = false;
  await check(config, ".", memory, outlets, at("23:00"));
  assert.equal(got.length, 0);
  await check(config, ".", memory, outlets, at("07:00"));
  await check(config, ".", memory, outlets, at("07:05"));
  mute.mock.restore();
  assert.equal(got.length, 1);
  assert.equal(got[0][0], "/botTOKEN/sendMessage");
  assert.equal(got[0][1].chat_id, "42");
  assert.match(got[0][1].text, /^Order won/);
});
test("watch --once remembers between runs", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bloom-"));
  const file = path.join(dir, "c.json");
  fs.writeFileSync(
    path.join(dir, "p.csv"),
    "symbol,price,previousClose\nA,110,100\n",
  );
  fs.writeFileSync(
    file,
    JSON.stringify({
      feeds: { quotes: "p.csv" },
      rules: [
        {
          id: "a",
          type: "price",
          conditions: [{ is: "price_above", value: 105 }],
        },
      ],
    }),
  );
  const go = () =>
    execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL("../cli.js", import.meta.url)),
        "watch",
        file,
        "--once",
      ],
      { encoding: "utf8" },
    );
  assert.match(go(), /"kind":"Price"/);
  assert.equal(go(), "");
  fs.rmSync(dir, { recursive: true });
});
test("the manifest is valid and the service answers the gateway", async (t) => {
  const { parseManifest } = await import("../shared/bloom-core.js");
  const { createService, listen } = await import("../shared/bloom-service.js");
  const read = (p) =>
    JSON.parse(fs.readFileSync(new URL(p, import.meta.url), "utf8"));
  const manifest = read("../bloom.json");
  parseManifest(manifest);
  const key = "k".repeat(40);
  const service = await createService({ manifest, rules: { run }, key });
  const port = await listen(service.server, 0);
  t.after(() => service.stop());
  const { quotes, news, events } = read("../src/sample.json");
  const r = await fetch("http://127.0.0.1:" + port + "/v2/run", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + key,
    },
    body: JSON.stringify({ quotes, news, events }),
  });
  assert.equal((await r.json()).summary.unread, news.length + events.length);
});
