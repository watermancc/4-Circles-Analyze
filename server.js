const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, "public");
const CONFIG_DIR = path.join(__dirname, "saved-configs");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, { "Content-Type": MIME_TYPES[".json"] });
  res.end(JSON.stringify(body));
}

function ensureConfigDir() {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 1024 * 1024) {
        reject(new Error("Request body too large."));
      }
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

function serveFile(res, filePath) {
  const ext = path.extname(filePath);
  const contentType = MIME_TYPES[ext] || "application/octet-stream";

  fs.readFile(filePath, (error, content) => {
    if (error) {
      sendJson(res, 500, { error: "Failed to read static file." });
      return;
    }

    res.writeHead(200, { "Content-Type": contentType });
    res.end(content);
  });
}

function normalizeSymbol(symbol) {
  return String(symbol || "").trim().toUpperCase();
}

function inferStockShortName(symbol) {
  const normalized = normalizeSymbol(symbol);
  if (!normalized) {
    return "";
  }

  return normalized.split(".")[0];
}

function toSafeSlug(value) {
  return String(value || "")
    .trim()
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "") || "config";
}

function buildConfigId(symbol, stockName) {
  return `${toSafeSlug(symbol)}_${toSafeSlug(stockName)}`;
}

function getConfigFilePath(configId) {
  return path.join(CONFIG_DIR, `${configId}.json`);
}

function toUnixTimestamp(dateText, endOfDay = false) {
  const suffix = endOfDay ? "T23:59:59Z" : "T00:00:00Z";
  const value = new Date(`${dateText}${suffix}`);
  if (Number.isNaN(value.getTime())) {
    return null;
  }
  return Math.floor(value.getTime() / 1000);
}

function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

function getWeekBucket(date) {
  const utcDate = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utcDate.getUTCDay() || 7;
  utcDate.setUTCDate(utcDate.getUTCDate() - day + 1);
  return formatDate(utcDate);
}

function getMonthBucket(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

function aggregateCandles(candles, interval) {
  if (interval === "1d") {
    return candles;
  }

  const buckets = new Map();
  for (const candle of candles) {
    const date = new Date(`${candle.date}T00:00:00Z`);
    const bucketKey = interval === "1wk" ? getWeekBucket(date) : getMonthBucket(date);

    if (!buckets.has(bucketKey)) {
      buckets.set(bucketKey, {
        date: bucketKey,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: candle.volume,
      });
      continue;
    }

    const current = buckets.get(bucketKey);
    current.high = Math.max(current.high, candle.high);
    current.low = Math.min(current.low, candle.low);
    current.close = candle.close;
    current.volume += candle.volume;
  }

  return Array.from(buckets.values()).sort((a, b) => a.date.localeCompare(b.date));
}

function sanitizeCandles(payload) {
  const timestamps = payload?.chart?.result?.[0]?.timestamp || [];
  const quote = payload?.chart?.result?.[0]?.indicators?.quote?.[0] || {};
  const { open = [], high = [], low = [], close = [], volume = [] } = quote;
  const candles = [];

  for (let index = 0; index < timestamps.length; index += 1) {
    const values = [open[index], high[index], low[index], close[index], volume[index]];
    if (values.some((item) => item == null || Number.isNaN(item))) {
      continue;
    }

    candles.push({
      date: formatDate(new Date(timestamps[index] * 1000)),
      open: Number(open[index]),
      high: Number(high[index]),
      low: Number(low[index]),
      close: Number(close[index]),
      volume: Number(volume[index]),
    });
  }

  return candles;
}

function parseStooqCsv(text, startDate, endDate) {
  const rows = text.trim().split(/\r?\n/);
  if (rows.length <= 1) {
    return [];
  }

  const candles = [];
  for (const row of rows.slice(1)) {
    const [date, open, high, low, close, volume] = row.split(",");
    if (!date || [open, high, low, close].some((value) => !value || value === "N/D")) {
      continue;
    }

    if (date < startDate || date > endDate) {
      continue;
    }

    candles.push({
      date,
      open: Number(open),
      high: Number(high),
      low: Number(low),
      close: Number(close),
      volume: volume && volume !== "N/D" ? Number(volume) : 0,
    });
  }

  return candles.sort((a, b) => a.date.localeCompare(b.date));
}

function buildStooqSymbol(symbol) {
  const lower = symbol.toLowerCase();
  return lower.includes(".") ? lower : `${lower}.us`;
}

async function fetchStockData(symbol, startDate, endDate) {
  const period1 = toUnixTimestamp(startDate);
  const period2 = toUnixTimestamp(endDate, true);

  if (!period1 || !period2 || period1 > period2) {
    throw new Error("Invalid date range.");
  }

  const url = new URL("https://stooq.com/q/d/l/");
  url.searchParams.set("s", buildStooqSymbol(symbol));
  url.searchParams.set("i", "d");

  const response = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0",
      Accept: "text/plain",
    },
  });

  if (!response.ok) {
    throw new Error(`Upstream request failed with status ${response.status}.`);
  }

  const text = await response.text();
  const candles = parseStooqCsv(text, startDate, endDate);
  if (candles.length === 0) {
    throw new Error("No price data returned for the selected range.");
  }

  return candles;
}

async function handleStockRequest(req, res, requestUrl) {
  const symbol = normalizeSymbol(requestUrl.searchParams.get("symbol"));
  const startDate = requestUrl.searchParams.get("startDate");
  const endDate = requestUrl.searchParams.get("endDate");
  const interval = requestUrl.searchParams.get("interval") || "1d";

  if (!symbol || !startDate || !endDate) {
    sendJson(res, 400, { error: "symbol, startDate and endDate are required." });
    return;
  }

  if (!["1d", "1wk", "1mo"].includes(interval)) {
    sendJson(res, 400, { error: "interval must be 1d, 1wk or 1mo." });
    return;
  }

  try {
    const dailyCandles = await fetchStockData(symbol, startDate, endDate);
    const candles = aggregateCandles(dailyCandles, interval);
    sendJson(res, 200, {
      symbol,
      stockName: inferStockShortName(symbol),
      startDate,
      endDate,
      interval,
      candles,
    });
  } catch (error) {
    sendJson(res, 502, { error: error.message });
  }
}

function listConfigs() {
  ensureConfigDir();

  return fs
    .readdirSync(CONFIG_DIR)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const filePath = path.join(CONFIG_DIR, name);
      const content = JSON.parse(fs.readFileSync(filePath, "utf8"));
      const stats = fs.statSync(filePath);

      return {
        id: content.id,
        fileName: content.fileName,
        symbol: content.symbol,
        stockName: content.stockName,
        updatedAt: stats.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function readConfig(configId) {
  ensureConfigDir();
  const filePath = getConfigFilePath(configId);
  if (!fs.existsSync(filePath)) {
    return null;
  }

  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

async function handleConfigListRequest(res) {
  try {
    sendJson(res, 200, { configs: listConfigs() });
  } catch (error) {
    sendJson(res, 500, { error: "Failed to read saved configs." });
  }
}

async function handleConfigGetRequest(res, requestUrl) {
  const configId = decodeURIComponent(requestUrl.pathname.replace("/api/configs/", ""));
  if (!configId) {
    sendJson(res, 400, { error: "Missing config id." });
    return;
  }

  try {
    const config = readConfig(configId);
    if (!config) {
      sendJson(res, 404, { error: "Config not found." });
      return;
    }

    sendJson(res, 200, { config });
  } catch (error) {
    sendJson(res, 500, { error: "Failed to read config." });
  }
}

function validateOverlayState(overlayState) {
  return Array.isArray(overlayState) && overlayState.every((group) => Array.isArray(group.items));
}

async function handleConfigSaveRequest(req, res) {
  try {
    const rawBody = await readBody(req);
    const payload = JSON.parse(rawBody || "{}");
    const symbol = normalizeSymbol(payload.symbol);
    const stockName = inferStockShortName(symbol);

    if (!symbol || !payload.startDate || !payload.endDate || !payload.interval) {
      sendJson(res, 400, { error: "symbol, startDate, endDate and interval are required." });
      return;
    }

    if (!validateOverlayState(payload.overlayState)) {
      sendJson(res, 400, { error: "overlayState is invalid." });
      return;
    }

    ensureConfigDir();
    const configId = buildConfigId(symbol, stockName);
    const fileName = `${symbol}_${stockName}.json`;
    const filePath = getConfigFilePath(configId);
    const record = {
      id: configId,
      fileName,
      symbol,
      stockName,
      startDate: payload.startDate,
      endDate: payload.endDate,
      interval: payload.interval,
      overlayState: payload.overlayState,
      savedAt: new Date().toISOString(),
    };

    fs.writeFileSync(filePath, JSON.stringify(record, null, 2));
    sendJson(res, 200, { config: record });
  } catch (error) {
    sendJson(res, 500, { error: "Failed to save config." });
  }
}

const server = http.createServer((req, res) => {
  const requestUrl = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "GET" && requestUrl.pathname === "/api/stock") {
    handleStockRequest(req, res, requestUrl);
    return;
  }

  if (req.method === "GET" && requestUrl.pathname === "/api/configs") {
    handleConfigListRequest(res);
    return;
  }

  if (req.method === "GET" && requestUrl.pathname.startsWith("/api/configs/")) {
    handleConfigGetRequest(res, requestUrl);
    return;
  }

  if (req.method === "POST" && requestUrl.pathname === "/api/configs/save") {
    handleConfigSaveRequest(req, res);
    return;
  }

  const targetPath = requestUrl.pathname === "/" ? "/index.html" : requestUrl.pathname;
  const safePath = path.normalize(targetPath).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, safePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: "Forbidden." });
    return;
  }

  fs.stat(filePath, (error, stats) => {
    if (error || !stats.isFile()) {
      sendJson(res, 404, { error: "Not found." });
      return;
    }

    serveFile(res, filePath);
  });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`Stock chart app running at http://${HOST}:${PORT}`);
  });
}

module.exports = {
  aggregateCandles,
  buildConfigId,
  fetchStockData,
  inferStockShortName,
  server,
};
