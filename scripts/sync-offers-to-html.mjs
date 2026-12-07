import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = process.cwd();
const HTML_PATH = path.join(ROOT, "index.html");
const OFFERS_PATH = path.join(ROOT, "offers.json");

const html = fs.readFileSync(HTML_PATH, "utf8");
const rawOffers = JSON.parse(fs.readFileSync(OFFERS_PATH, "utf8"));

function findOffersBlock(source) {
  const declMatch = /(?:const|let|var)\s+OFFERS\s*=\s*/.exec(source);
  if (!declMatch) {
    throw new Error("Could not locate `const OFFERS = [ ... ];` in index.html");
  }
  const arrayStart = source.indexOf("[", declMatch.index + declMatch[0].length);
  if (arrayStart === -1) {
    throw new Error("Could not locate opening `[` for `OFFERS` in index.html");
  }

  // Prefer the section boundary right after `OFFERS = [...];` when present so
  // even a previously corrupted array can be cleanly replaced.
  const brandCommentIdx = source.indexOf("// AUTHENTIC ORIGINAL BRAND LOGOS", arrayStart);
  if (brandCommentIdx !== -1) {
    const semiIdx = source.lastIndexOf("];", brandCommentIdx);
    if (semiIdx > arrayStart) {
      return { arrayStart, arrayEnd: semiIdx + 1 };
    }
  }

  let depth = 0;
  let inString = false;
  let quoteChar = "";
  let escaped = false;

  for (let i = arrayStart; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quoteChar) {
        inString = false;
        quoteChar = "";
      }
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      inString = true;
      quoteChar = ch;
    } else if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) {
        return { arrayStart, arrayEnd: i + 1 };
      }
    }
  }

  throw new Error("Could not locate closing `]` for `OFFERS` in index.html");
}

function loadExistingOffers(htmlSource, arrayStart, arrayEnd) {
  try {
    const parsed = vm.runInNewContext(htmlSource.slice(arrayStart, arrayEnd));
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // Fall through to backup recovery if index.html OFFERS was corrupted
  }
  const bakPath = path.join(ROOT, "index.html.bak");
  if (fs.existsSync(bakPath)) {
    const bakHtml = fs.readFileSync(bakPath, "utf8");
    const bakBlock = findOffersBlock(bakHtml);
    const parsedBak = vm.runInNewContext(bakHtml.slice(bakBlock.arrayStart, bakBlock.arrayEnd));
    if (Array.isArray(parsedBak)) return parsedBak;
  }
  return [];
}

function safeOfferUrl(url) {
  const raw = String(url || "").trim();
  return /^https?:\/\//i.test(raw) ? raw : "#all-offers";
}

function serializeForInlineScript(data) {
  return JSON.stringify(data, null, 2)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

const { arrayStart, arrayEnd } = findOffersBlock(html);
const existingList = loadExistingOffers(html, arrayStart, arrayEnd);
const existingByName = new Map();
for (const item of existingList) {
  if (item && item.name) {
    existingByName.set(String(item.name).trim().toLowerCase(), item);
  }
}

const PALETTE = [
  "#18181b",
  "#0f172a",
  "#1e293b",
  "#1d4ed8",
  "#0369a1",
  "#0f766e",
  "#15803d",
  "#4338ca",
  "#6d28d9",
  "#be123c",
  "#b45309"
];

function pickAccent(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return PALETTE[hash % PALETTE.length];
}

function makeMonogram(name) {
  const cleaned = String(name || "")
    .replace(/[^a-zA-Z0-9\s]/g, " ")
    .trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  const single = words[0] || "SD";
  return single.slice(0, 2).toUpperCase();
}

function extractDomain(url, fallbackName) {
  const raw = String(url || "").trim();
  if (raw) {
    try {
      return new URL(raw).hostname.replace(/^www\./i, "");
    } catch {
      // fall through
    }
  }
  return (
    String(fallbackName || "example")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "") + ".com"
  );
}

function mapCategory(item) {
  const cat = String(item.category || "");
  const text = `${cat} ${item.headline || ""} ${item.offer || ""} ${(item.tags || []).join(" ")}`.toLowerCase();

  if (cat === "AI & APIs") return "AI";
  if (cat === "Domains & Hosting") return "Domains";
  if (cat === "Design & Media" || cat === "CAD & Engineering") return "Design";
  if (cat === "Security & Privacy") return "Security";
  if (cat === "Learning & Research") return "Learn";
  if (cat === "Productivity & Notes") return "Productivity";
  if (cat === "Developer & Cloud") {
    if (/\b(cloud|aws|azure|gcp|google cloud|digitalocean|linode|vultr|heroku|render|vercel|netlify|railway|fly\.io|hosting|server|vps|kubernetes)\b/.test(text)) {
      return "Cloud";
    }
    return "Dev Tools";
  }
  return "Productivity";
}

function mapMarqueeType(item, mappedCat) {
  const text = `${item.category || ""} ${item.offer_type || ""} ${item.headline || ""} ${(item.tags || []).join(" ")}`.toLowerCase();
  if (mappedCat === "Domains" || /\bdomain\b/.test(text)) return "domain";
  if (mappedCat === "Learn" || /\b(course|courses|bootcamp|training|certification|tutorial|learn)\b/.test(text)) {
    return "course";
  }
  if (/\b(credit|credits|\$\d+\s*credit)\b/.test(text) || mappedCat === "Cloud" || mappedCat === "AI") {
    return "credit";
  }
  return "license";
}

function mapProof(proofList) {
  const codes = new Set();
  for (const p of proofList || []) {
    const s = String(p).toLowerCase();
    if (s.includes("github")) codes.add("github");
    if (s.includes("email") || s.includes(".edu") || s.includes(".ac.in") || s.includes("sheerid") || s.includes("unidays") || s.includes("student beans")) {
      codes.add("edu");
    }
    if (s.includes("id") || s.includes("card") || s.includes("open to all")) {
      codes.add("id");
    }
  }
  if (codes.size === 0) {
    codes.add("edu");
    codes.add("id");
  }
  return [...codes];
}

function mapLevels(levelList) {
  const codes = new Set();
  for (const lvl of levelList || []) {
    const s = String(lvl).toLowerCase();
    if (s.includes("all students")) {
      codes.add("undergrad");
      codes.add("grad");
      codes.add("highschool");
      codes.add("bootcamp");
    }
    if (s.includes("high school") || s.includes("diploma")) codes.add("highschool");
    if (s.includes("bachelor")) codes.add("undergrad");
    if (s.includes("master") || s.includes("phd")) codes.add("grad");
    if (s.includes("bootcamp")) codes.add("bootcamp");
  }
  if (codes.size === 0) {
    codes.add("undergrad");
    codes.add("grad");
  }
  return [...codes];
}

function buildSteps(item, hasUrl) {
  const proofs = (item.verification_proof || []).join(" or ") || "your student status";
  const step1 = `Prepare verification via ${proofs}.`;
  const step2 = hasUrl
    ? item.url_type === "official_site"
      ? `Open ${item.company}'s official website and follow the student discount or eligibility instructions.`
      : `Open the official ${item.company} student page and sign in or create an account.`
    : `Visit ${item.company}'s official website and search for their student or education program.`;
  const step3 =
    item.payment_card && item.payment_card.required === false
      ? "Activate the student perk (no payment card required upfront)."
      : "Complete verification and apply the student benefit to your account.";
  return [step1, step2, step3];
}

function buildCaveat(item, hasUrl) {
  const caveatParts = [];
  if (item.caveat) caveatParts.push(String(item.caveat).trim());
  if (item.payment_card && item.payment_card.billing_note) {
    caveatParts.push(String(item.payment_card.billing_note).trim());
  }
  if (!hasUrl) {
    caveatParts.push("Direct student landing URL pending verification; check official site.");
  }
  return caveatParts.join(" ");
}

const activeOffers = rawOffers.filter((o) => o && o.status !== "expired");

const synced = activeOffers.map((item) => {
  const key = String(item.company || "").trim().toLowerCase();
  const existing = existingByName.get(key);
  const rawUrl = String(item.url || "").trim();
  const hasUrl = /^https?:\/\//i.test(rawUrl);

  if (existing) {
    const isSyncedEntry = existing.id === (item.id || item.slug);
    const resolvedUrl = hasUrl ? rawUrl : safeOfferUrl(existing.url);
    return {
      ...existing,
      domain: hasUrl && (isSyncedEntry || existing.url === "#all-offers")
        ? extractDomain(rawUrl, item.company)
        : existing.domain,
      url: resolvedUrl,
      noCard:
        item.payment_card && typeof item.payment_card.required === "boolean"
          ? !item.payment_card.required
          : existing.noCard,
      caveat: isSyncedEntry ? buildCaveat(item, hasUrl) : existing.caveat,
      steps: isSyncedEntry ? buildSteps(item, hasUrl) : existing.steps
    };
  }

  const mappedCat = mapCategory(item);
  const noCard = Boolean(item.payment_card && item.payment_card.required === false);
  const autoRenews = Boolean(item.payment_card && item.payment_card.auto_renewal === true);
  const primaryProof = (item.verification_proof && item.verification_proof[0]) || "Student Verification";
  const accessLabel = `${noCard ? "No card" : "Card may apply"} · ${primaryProof}`;

  const extraTags = Array.isArray(item.tags) ? item.tags.filter(Boolean) : [];
  const mergedTags = [...new Set([mappedCat, ...(item.category ? [item.category] : []), ...extraTags])].slice(0, 4);

  const numericValue = Number(item.estimated_value_usd) || 0;
  const valueLabel =
    String(item.value_label || "").trim() ||
    (numericValue > 0 ? `$${numericValue}` : String(item.offer_type || "Student Perk"));

  return {
    id: item.id || item.slug,
    name: item.company,
    domain: extractDomain(rawUrl, item.company),
    program: item.headline || `${item.company} Student Offer`,
    category: mappedCat,
    tags: mergedTags,
    offer: item.offer || item.headline || `${item.company} student discount`,
    access: accessLabel,
    noCard,
    autoRenews,
    proof: mapProof(item.verification_proof),
    levels: mapLevels(item.academic_levels),
    valueLabel,
    numericValue,
    marqueeType: mapMarqueeType(item, mappedCat),
    accent: pickAccent(String(item.company || item.id)),
    monogram: makeMonogram(item.company),
    url: hasUrl ? rawUrl : "#all-offers",
    caveat: buildCaveat(item, hasUrl),
    steps: buildSteps(item, hasUrl)
  };
});

const serialized = serializeForInlineScript(synced);
// Validate generated array literal before splicing into index.html
const parsedCheck = vm.runInNewContext(serialized);
if (!Array.isArray(parsedCheck) || parsedCheck.length !== synced.length) {
  throw new Error("Serialized OFFERS validation failed");
}

const updatedHtml = (
  html.slice(0, arrayStart) + serialized + html.slice(arrayEnd)
).replace(/\r\n/g, "\n");
fs.writeFileSync(HTML_PATH, updatedHtml, "utf8");

console.log(
  JSON.stringify(
    {
      previous_count: existingList.length,
      synced_active_count: synced.length,
      excluded_expired_count: rawOffers.length - activeOffers.length
    },
    null,
    2
  )
);