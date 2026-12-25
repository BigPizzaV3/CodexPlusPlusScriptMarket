"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

const scriptPath = path.join(__dirname, "../scripts/codex-daily-token-usage.js");
const rootSelector = "#codex-daily-token-usage";

async function setup(page) {
  await page.route("**/*", (route) => {
    if (route.request().url() !== "https://usage.test/") return route.abort();
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><style>
        body { margin: 0 }
        header { position: fixed; inset: 0 0 auto; height: 38px }
        nav { display: flex; justify-content: flex-end; gap: 8px; padding-right: 76px }
        nav button { width: 32px; height: 30px }
        main { padding-top: 115px }
      </style>
      <header class="draggable"><nav class="ms-auto flex shrink-0 items-center">
        ${"<button>+</button>".repeat(8)}
      </nav></header>
      <main><div id="stream"></div><button id="probe">Message action</button></main>`,
    });
  });
  await page.goto("https://usage.test/");
  await page.evaluate(() => {
    window.__codexTokenUsage = { export: () => ({ turns: [] }) };
    // 正文按钮不参与顶栏避让，借此检测是否反复测量了整页控件。
    window.measurements = 0;
    const probe = document.querySelector("#probe");
    const rect = probe.getBoundingClientRect.bind(probe);
    probe.getBoundingClientRect = () => {
      window.measurements++;
      return rect();
    };
  });
  await page.addScriptTag({ path: scriptPath });
  await page.waitForSelector(rootSelector);
  await page.waitForTimeout(450);
}

async function checkStreaming(page) {
  const reads = await page.evaluate(async () => {
    window.measurements = 0;
    const stream = document.querySelector("#stream");
    for (let i = 0; i < 30; i++) {
      stream.classList.toggle("pending");
      stream.style.opacity = i % 2 ? "1" : "0.9";
      stream.textContent = String(i);
      stream.append(document.createElement("span"));
      await new Promise(requestAnimationFrame);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    return window.measurements;
  });
  assert.equal(reads, 0, "chat updates must not remeasure message actions");
}

async function checkLayout(page) {
  const right = () => page.locator(rootSelector).evaluate((node) => node.getBoundingClientRect().right);
  const waitForMove = (previous) => page.waitForFunction(({ selector, previous }) => {
    const rect = document.querySelector(selector).getBoundingClientRect();
    return rect.left >= 0 && rect.right < previous && rect.right <= document.querySelector("nav button").getBoundingClientRect().left;
  }, { selector: rootSelector, previous });

  const before = await right();
  await page.evaluate(() => {
    const header = document.querySelector("header");
    const next = header.cloneNode(true);
    next.querySelector("nav").prepend(document.createElement("button"));
    header.replaceWith(next);
  });
  await waitForMove(before);
  const replaced = await right();
  await page.evaluate(() => {
    const nav = document.querySelector("nav");
    for (let i = 0; i < 50; i++) nav.style.paddingRight = (80 + i) + "px";
  });
  await waitForMove(replaced);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("resize"));
    window.__codexDailyTokenUsage.destroy();
    window.measurements = 0;
  });
  await page.waitForTimeout(300);
  assert.equal(await page.locator(rootSelector).count(), 0);
  assert.equal(await page.evaluate(() => window.measurements), 0);
}

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await setup(page);
    await checkStreaming(page);
    await checkLayout(page);
    assert.deepEqual(errors, []);
    console.log("codex-daily-token-usage: browser checks passed");
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
