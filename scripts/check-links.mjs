import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const OFFERS_PATH = path.join(ROOT, "offers.json");
const REPORT_PATH = path.join(ROOT, "link-audit.json");

function getOffersArray() {
  if (!fs.existsSync(OFFERS_PATH)) {
    throw new Error(`Missing offers.json at ${OFFERS_PATH}`);
  }
  const parsed = JSON.parse(fs.readFileSync(OFFERS_PATH, "utf8"));
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.offers)) return parsed.offers;
  throw new Error("offers.json must be a JSON array or { offers: [...] }.");
}

async function fetchWithTimeout(url, method, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method,
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
      }
    });
  } finally {
    clearTimeout(timer);
  }
}

async function checkUrl(targetUrl) {
  try {
    new URL(targetUrl);
  } catch {
    return { state: "broken", status: null, finalUrl: targetUrl, detail: "Invalid URL format" };
  }

  try {
    let res = await fetchWithTimeout(targetUrl, "HEAD");
    if (res.status === 405 || res.status === 403 || res.status === 429 || res.status === 501) {
      res = await fetchWithTimeout(targetUrl, "GET");
    }

    const status = res.status;
    const finalUrl = res.url || targetUrl;

    if (status === 403 || status === 429) {
      return {
        state: "bot_blocked",
        status,
        finalUrl,
        detail: `HTTP ${status} (bot/WAF protection — verify manually in browser)`
      };
    }

    if (status >= 200 && status < 300) {
      const redirected = finalUrl.replace(/\/+$/, "") !== targetUrl.replace(/\/+$/, "");
      return {
        state: redirected ? "redirect" : "reachable",
        status,
        finalUrl,
        detail: redirected ? `HTTP ${status} (redirected to ${finalUrl})` : `HTTP ${status} OK`
      };
    }

    return {
      state: "broken",
      status,
      finalUrl,
      detail: `HTTP ${status}`
    };
  } catch (err) {
    return {
      state: "broken",
      status: null,
      finalUrl: targetUrl,
      detail: err instanceof Error ? err.message : String(err)
    };
  }
}

async function main() {
  const args = process.argv.slice(2);
  let limit = 0;
  let onlyMissing = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--limit" && args[i + 1]) {
      limit = Number.parseInt(args[++i], 10) || 0;
    } else if (args[i] === "--only-missing") {
      onlyMissing = true;
    }
  }

  const offers = getOffersArray();
  let targets = offers.map((item, idx) => ({ item, idx }));
  if (onlyMissing) {
    targets = targets.filter(({ item }) => !String(item.url || "").trim());
  }
  if (limit > 0) {
    targets = targets.slice(0, limit);
  }

  const concurrency = 8;
  const results = [];
  let cursor = 0;

  async function worker() {
    while (cursor < targets.length) {
      const { item, idx } = targets[cursor++];
      const id = item.id || `offer-${idx + 1}`;
      const company = item.company || `Item #${idx + 1}`;
      const rawUrl = String(item.url || "").trim();

      if (!rawUrl) {
        results.push({
          id,
          company,
          url: "",
          final_url: "",
          status: null,
          state: "missing_url",
          detail: "No URL field populated"
        });
        continue;
      }

      const outcome = await checkUrl(rawUrl);
      results.push({
        id,
        company,
        url: rawUrl,
        final_url: outcome.finalUrl,
        status: outcome.status,
        state: outcome.state,
        detail: outcome.detail
      });
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const summary = {
    checked_at: new Date().toISOString(),
    total_checked: results.length,
    reachable: results.filter((r) => r.state === "reachable").length,
    redirect: results.filter((r) => r.state === "redirect").length,
    bot_blocked: results.filter((r) => r.state === "bot_blocked").length,
    broken: results.filter((r) => r.state === "broken").length,
    missing_url: results.filter((r) => r.state === "missing_url").length,
    flagged_items: results.filter((r) => r.state !== "reachable")
  };

  fs.writeFileSync(REPORT_PATH, JSON.stringify(summary, null, 2) + "\n", "utf8");
  console.log(
    JSON.stringify(
      {
        report_written: "link-audit.json",
        total_checked: summary.total_checked,
        reachable: summary.reachable,
        redirect: summary.redirect,
        bot_blocked: summary.bot_blocked,
        broken: summary.broken,
        missing_url: summary.missing_url
      },
      null,
      2
    )
  );
}

main();