// Checks the standalone /bouquet page against a running site, then saves screenshots.
// Run from the site folder, with the site already running:
//   npm run build && npm start        (in one terminal)
//   node scripts/check-bouquet.mjs                      (http://localhost:3000, compared with public/bouquet.html and public/bouquet-og.png)
//   node scripts/check-bouquet.mjs https://www.salviavarghese.com     (same checks against production)
//   node scripts/check-bouquet.mjs <base-url> [html-file] [og-file] [screenshots-folder]
// Exits with a non-zero code if any check fails.

import { chromium } from "playwright";
import { readFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");

const base = (process.argv[2] || "http://localhost:3000").replace(/\/$/, "");
const htmlSrc = process.argv[3] || join(repo, "public", "bouquet.html");
const ogSrc = process.argv[4] || join(repo, "public", "bouquet-og.png");
const outDir = process.argv[5] || "bouquet-shots";
mkdirSync(outDir, { recursive: true });

let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  (" + detail + ")" : ""}`);
  if (!ok) failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 1. what the server sends -------------------------------------------------
{
  const res = await fetch(`${base}/bouquet`, { redirect: "manual" });
  const body = Buffer.from(await res.arrayBuffer());
  check("/bouquet returns 200", res.status === 200, `status ${res.status}`);
  check("/bouquet is text/html", /^text\/html/.test(res.headers.get("content-type") || ""), res.headers.get("content-type"));
  check("/bouquet is byte-identical to the repo file public/bouquet.html", body.equals(readFileSync(htmlSrc)), `${body.length} bytes served`);
  const text = body.toString("utf8");
  check("/bouquet has no site layout or Next scripts", !text.includes("_next/") && !text.includes("Skip to content"));

  // canonical, og:url and og:image must point at www, because the bare domain redirects there
  const tag = (re) => (text.match(re) || [])[1] || "";
  const canonical = tag(/<link rel="canonical" href="([^"]*)"/);
  const ogUrl = tag(/<meta property="og:url" content="([^"]*)"/);
  const ogImage = tag(/<meta property="og:image" content="([^"]*)"/);
  check("canonical is https://www.salviavarghese.com/bouquet", canonical === "https://www.salviavarghese.com/bouquet", canonical);
  check("og:url is https://www.salviavarghese.com/bouquet", ogUrl === "https://www.salviavarghese.com/bouquet", ogUrl);
  check("og:image is https://www.salviavarghese.com/bouquet-og.png", ogImage === "https://www.salviavarghese.com/bouquet-og.png", ogImage);
  // fetch the og:image exactly as the page states it: it must load directly, with no redirect
  if (new URL(ogImage).origin === new URL(base).origin) {
    const img = await fetch(ogImage, { redirect: "manual" });
    check("og:image URL loads directly (200, image/png, no redirect)", img.status === 200 && img.headers.get("content-type") === "image/png", `status ${img.status}, ${img.headers.get("content-type")}`);
  } else {
    console.log(`SKIP  og:image URL fetch (page says ${new URL(ogImage).origin}, testing ${new URL(base).origin})`);
  }
}
{
  const res = await fetch(`${base}/bouquet-og.png`, { redirect: "manual" });
  const body = Buffer.from(await res.arrayBuffer());
  check("/bouquet-og.png returns 200 as image/png", res.status === 200 && res.headers.get("content-type") === "image/png", `status ${res.status}, ${res.headers.get("content-type")}`);
  check("/bouquet-og.png is byte-identical to the repo file public/bouquet-og.png", body.equals(readFileSync(ogSrc)));
}
{
  const res = await fetch(`${base}/bouquet.html`, { redirect: "manual" });
  const loc = res.headers.get("location") || "";
  check("/bouquet.html redirects to /bouquet", [301, 308].includes(res.status) && /\/bouquet$/.test(loc), `status ${res.status}, location ${loc}`);
  const followed = await fetch(`${base}/bouquet.html`, { redirect: "follow" });
  check("/bouquet.html ends on a 200 (no redirect loop)", followed.status === 200 && /\/bouquet$/.test(followed.url), `status ${followed.status}, ${followed.url}`);
}

// ---- 2. what a browser does with it -------------------------------------------
const browser = await chromium.launch();

async function installSnap(page) {
  await page.evaluate(() => {
    const c = document.getElementById("stage"), g = c.getContext("2d");
    window.__s = {};
    window.__snap = (k) => { window.__s[k] = g.getImageData(0, 0, c.width, c.height).data; };
    window.__diff = (a, b) => {
      const A = window.__s[a], B = window.__s[b]; let n = 0;
      for (let i = 0; i < A.length; i += 4) if (A[i] !== B[i] || A[i + 1] !== B[i + 1] || A[i + 2] !== B[i + 2]) n++;
      return n;
    };
  });
  const snap = (k) => page.evaluate((k) => window.__snap(k), k);
  const diff = (a, b) => page.evaluate(([a, b]) => window.__diff(a, b), [a, b]);
  return { snap, diff };
}

async function inBrowser(label, viewport, mobile) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  const problems = [];
  page.on("console", (m) => m.type() === "error" && problems.push(`console: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => problems.push(`requestfailed: ${r.url()}`));
  page.on("response", (r) => r.status() >= 400 && problems.push(`http ${r.status()}: ${r.url()}`));

  await page.goto(`${base}/bouquet`, { waitUntil: "networkidle" });
  await page.waitForSelector("#stage");
  // The opening animation runs for about 1.4s, and the page adds "show" to #hint once it is over.
  // Wait for that before looking at the bouquet: mid-opening, flowers are still appearing, so the
  // spin and press checks would be measuring the opening. (Dragging early also cancels the hint.)
  await page.waitForSelector("#hint.show", { timeout: 8000 });
  await sleep(450); // the hint fades in over 400ms
  await page.screenshot({ path: join(outDir, `bouquet-${label}-on-load.png`) });
  // The sky (twinkling stars, drifting hearts) keeps moving while the bouquet is held still, so a
  // whole-canvas hash can't tell "bouquet turned" from "sky twinkled". Count changed pixels instead:
  // twinkle alone changes a few hundred, turning the bouquet changes tens of thousands.
  const { snap, diff } = await installSnap(page);
  const TURNED = 10000; // pixels that must change to count as "the bouquet turned"
  const STILL = 3000;   // most pixels sky twinkle may change while the bouquet is held

  // spins on its own
  await snap("idle0");
  await sleep(700);
  await snap("idle1");
  const spun = await diff("idle0", "idle1");
  check(`[${label}] spins on its own`, spun > TURNED, `${spun} pixels changed in 700ms`);

  // drag turns it: held still while pressed, moves when dragged, hint hides
  const box = await page.locator("#stage").boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  if (mobile) {
    const cdp = await ctx.newCDPSession(page);
    const touch = (type, px) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: px, y }] });
    await touch("touchStart", x);
    await sleep(250);
    await snap("held0");
    await sleep(300);
    await snap("held1");
    for (let i = 1; i <= 8; i++) { await touch("touchMove", x + i * 15); await sleep(30); }
    await sleep(100);
    await snap("moved");
    await touch("touchEnd");
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await sleep(250);
    await snap("held0");
    await sleep(300);
    await snap("held1");
    await page.mouse.move(x + 150, y + 20, { steps: 8 });
    await sleep(100);
    await snap("moved");
    await page.mouse.up();
  }
  const still = await diff("held0", "held1");
  check(`[${label}] pressing stops the spin`, still < STILL, `${still} pixels changed in 300ms (sky twinkle only)`);
  const dragged = await diff("held1", "moved");
  check(`[${label}] dragging turns the bouquet`, dragged > TURNED, `${dragged} pixels changed`);
  const hintHidden = await page.evaluate(() => !document.getElementById("hint").classList.contains("show"));
  check(`[${label}] hint hides after a drag`, hintHidden);

  // layout
  const m = await page.evaluate(() => ({
    docW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth, innerW: window.innerWidth,
    docH: document.documentElement.scrollHeight, innerH: window.innerHeight,
  }));
  check(`[${label}] no horizontal scroll`, m.docW <= m.innerW && m.bodyW <= m.innerW, `scrollWidth ${m.docW}/${m.bodyW} vs ${m.innerW}`);
  check(`[${label}] no vertical scroll`, m.docH <= m.innerH, `scrollHeight ${m.docH} vs ${m.innerH}`);

  await page.mouse.move(2, 2); // keep the cursor off the bouquet
  await page.screenshot({ path: join(outDir, `bouquet-${label}-after-drag.png`) });
  check(`[${label}] no console errors, page errors or failed requests`, problems.length === 0, problems.join(" | "));
  await ctx.close();
}

// With prefers-reduced-motion the page must sit still until the user acts, and arrow keys must still turn it.
async function reducedMotionAndKeyboard(label, viewport) {
  const ctx = await browser.newContext({ viewport, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  await page.goto(`${base}/bouquet`, { waitUntil: "networkidle" });
  await page.waitForSelector("#stage");
  const hintShown = await page.evaluate(() => document.getElementById("hint").classList.contains("show"));
  check(`[${label}] reduced motion: hint has the show class on load`, hintShown);
  const { snap, diff } = await installSnap(page);
  await snap("r0");
  await sleep(600);
  await snap("r1");
  const idle = await diff("r0", "r1");
  check(`[${label}] reduced motion: stays still on its own`, idle < 50, `${idle} pixels changed in 600ms`);
  await page.locator("#stage").focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowLeft");
  await sleep(150);
  await snap("r2");
  const keyed = await diff("r1", "r2");
  check(`[${label}] arrow keys turn it`, keyed > 10000, `${keyed} pixels changed`);
  await ctx.close();
}

await inBrowser("390x760", { width: 390, height: 760 }, true);
await inBrowser("1440x900", { width: 1440, height: 900 }, false);
await reducedMotionAndKeyboard("390x760", { width: 390, height: 760 });
await reducedMotionAndKeyboard("1440x900", { width: 1440, height: 900 });
await browser.close();

console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
