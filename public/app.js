const form = document.getElementById("stock-form");
const symbolInput = document.getElementById("symbol");
const startDateInput = document.getElementById("startDate");
const endDateInput = document.getElementById("endDate");
const intervalInput = document.getElementById("interval");
const canvas = document.getElementById("chart");
const ctx = canvas.getContext("2d");
const statusEl = document.getElementById("status");
const metaSymbolEl = document.getElementById("meta-symbol");
const metaCountEl = document.getElementById("meta-count");
const metaRangeEl = document.getElementById("meta-range");
const overlayForm = document.getElementById("overlay-form");
const overlayFieldset = document.getElementById("overlay-fieldset");
const overlayHintEl = document.getElementById("overlay-hint");
const overlayGroupsEl = document.getElementById("overlay-groups");
const overlayLimitEl = document.getElementById("overlay-limit");
const savedConfigsSelectEl = document.getElementById("saved-configs-select");
const saveConfigButtonEl = document.getElementById("save-config-button");
const loadConfigButtonEl = document.getElementById("load-config-button");
const chartScrollbarEl = document.getElementById("chart-scrollbar");
const chartScrollbarThumbEl = document.getElementById("chart-scrollbar-thumb");
const resetViewButtonEl = document.getElementById("reset-view-button");

const MAX_LARGE_CYCLES = 5;
const MAX_SMALL_CYCLE_TOTAL = 12;
const MAX_EXTRA_SMALL_CYCLES = 8;
const MIN_VISIBLE_CANDLES = 12;
const ZOOM_STEP = 1.16;

const CYCLE_CONFIGS = {
  politics: {
    key: "politics",
    label: "政治周期",
    fill: "rgba(163, 54, 64, 0.18)",
    stroke: "rgba(163, 54, 64, 0.42)",
    swatchClass: "overlay-politics",
    placeholder: "例如 政策扰动期",
  },
  economy: {
    key: "economy",
    label: "经济周期",
    fill: "rgba(198, 128, 55, 0.18)",
    stroke: "rgba(198, 128, 55, 0.42)",
    swatchClass: "overlay-economy",
    placeholder: "例如 宏观走弱",
  },
  industry: {
    key: "industry",
    label: "产业周期",
    fill: "rgba(58, 116, 141, 0.16)",
    stroke: "rgba(58, 116, 141, 0.40)",
    swatchClass: "overlay-industry",
    placeholder: "例如 行业库存调整",
  },
  business: {
    key: "business",
    label: "业务周期",
    fill: "rgba(72, 113, 91, 0.16)",
    stroke: "rgba(72, 113, 91, 0.40)",
    swatchClass: "overlay-business",
    placeholder: "例如 产品换代空窗",
  },
};

const BASE_CYCLE_KEYS = Object.keys(CYCLE_CONFIGS);

let latestCandles = [];
let latestSymbol = "";
let latestStockName = "";
let latestQueryRange = null;
let groupIdSeed = 1;
let itemIdSeed = 1;
let overlayState = [createLargeCycle()];
let savedConfigs = [];
let viewport = {
  offset: 0,
  visibleCount: 0,
  yZoom: 1,
};
let chartGeometry = null;
let panState = null;
let scrollbarDragState = null;

initializeDefaultFilters();
renderOverlayEditor();
setOverlayEnabled(false);
drawEmptyState("等待查询");
refreshSavedConfigs();
loadChart();

function formatDateInput(date) {
  return date.toISOString().slice(0, 10);
}

function getLatestTradingDay(baseDate = new Date()) {
  const date = new Date(Date.UTC(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate()));
  const day = date.getUTCDay();

  if (day === 0) {
    date.setUTCDate(date.getUTCDate() - 2);
  } else if (day === 1) {
    date.setUTCDate(date.getUTCDate() - 3);
  } else if (day === 6) {
    date.setUTCDate(date.getUTCDate() - 1);
  } else {
    date.setUTCDate(date.getUTCDate() - 1);
  }

  return date;
}

function getDefaultEndDateText() {
  return formatDateInput(getLatestTradingDay());
}

function getDefaultStartDateText(endDateText) {
  const date = new Date(`${endDateText}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) {
    return formatDateInput(new Date());
  }
  date.setUTCFullYear(date.getUTCFullYear() - 1);
  return formatDateInput(date);
}

function initializeDefaultFilters() {
  const defaultEndDateText = getDefaultEndDateText();
  const defaultStartDateText = getDefaultStartDateText(defaultEndDateText);

  if (!startDateInput.value) {
    startDateInput.value = defaultStartDateText;
  }
  if (!endDateInput.value) {
    endDateInput.value = defaultEndDateText;
  }
  if (!intervalInput.value) {
    intervalInput.value = "1d";
  }
  symbolInput.value = symbolInput.value || "AAPL";
}

function escapeAttribute(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.style.color = isError ? "#9b2226" : "#5a6870";
}

function cloneOverlayState(sourceState) {
  return sourceState.map((group) => ({
    ...group,
    items: group.items.map((item) => ({ ...item })),
  }));
}

function updateMeta(symbol, candles) {
  metaSymbolEl.textContent = symbol || "-";
  metaCountEl.textContent = String(candles.length);

  if (candles.length === 0) {
    metaRangeEl.textContent = "-";
    return;
  }

  const low = Math.min(...candles.map((item) => item.low));
  const high = Math.max(...candles.map((item) => item.high));
  metaRangeEl.textContent = `${low.toFixed(2)} - ${high.toFixed(2)}`;
}

function createSmallCycle(type, extra = false) {
  return {
    id: itemIdSeed++,
    type,
    startDate: "",
    endDate: "",
    note: "",
    collapsed: false,
    extra,
  };
}

function createLargeCycle() {
  return {
    id: groupIdSeed++,
    collapsed: false,
    items: BASE_CYCLE_KEYS.map((key) => createSmallCycle(key)),
    nextType: "politics",
  };
}

function normalizeOverlayState(rawState) {
  if (!Array.isArray(rawState) || rawState.length === 0) {
    return [createLargeCycle()];
  }

  return rawState.map((group) => ({
    id: groupIdSeed++,
    collapsed: Boolean(group.collapsed),
    nextType: BASE_CYCLE_KEYS.includes(group.nextType) ? group.nextType : "politics",
    items:
      Array.isArray(group.items) && group.items.length
        ? group.items.map((item) => ({
            id: itemIdSeed++,
            type: BASE_CYCLE_KEYS.includes(item.type) ? item.type : "politics",
            startDate: String(item.startDate || ""),
            endDate: String(item.endDate || ""),
            note: String(item.note || ""),
            collapsed: Boolean(item.collapsed),
            extra: Boolean(item.extra),
          }))
        : BASE_CYCLE_KEYS.map((key) => createSmallCycle(key)),
  }));
}

function setOverlayEnabled(enabled) {
  overlayFieldset.disabled = !enabled;
  overlayHintEl.textContent = enabled
    ? "先设置基础行情，再为每套大周期添加或折叠小周期；修改后图表会立即重绘。"
    : "先完成股票查询，再设置四类周期的覆盖范围和备注。";
  renderOverlayEditor();
}

function drawEmptyState(message) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#f7fafb";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#7a8b93";
  ctx.font = "28px Segoe UI";
  ctx.textAlign = "center";
  ctx.fillText(message, canvas.width / 2, canvas.height / 2);
  updateScrollbarUI();
}

function renderOverlayEditor() {
  overlayGroupsEl.innerHTML = overlayState
    .map((group, groupIndex) => {
      const canRemoveGroup = overlayState.length > 1;
      const extraItemsCount = group.items.filter((item) => item.extra).length;
      const canAddItem = group.items.length < MAX_SMALL_CYCLE_TOTAL && extraItemsCount < MAX_EXTRA_SMALL_CYCLES;

      return `
        <section class="overlay-group">
          <div class="overlay-group-head">
            <div class="overlay-group-title">
              <div>
                <strong>大周期 ${groupIndex + 1}</strong>
                <span>${group.items.length} 个小周期，支持折叠与叠加显示</span>
              </div>
            </div>
            <div class="overlay-group-actions">
              ${canRemoveGroup ? `<button class="ghost-danger" type="button" data-action="remove-group" data-group-id="${group.id}">删除</button>` : ""}
              <button class="ghost-subtle" type="button" data-action="toggle-group" data-group-id="${group.id}">
                ${group.collapsed ? "展开大周期" : "折叠大周期"}
              </button>
            </div>
          </div>
          ${
            group.collapsed
              ? ""
              : `
                <div class="overlay-group-body">
                  <div class="overlay-item-list">
                    ${group.items
                      .map((item, itemIndex) => {
                        const config = CYCLE_CONFIGS[item.type];
                        const minAttr = latestQueryRange?.startDate || "";
                        const maxAttr = latestQueryRange?.endDate || "";

                        return `
                          <article class="overlay-item ${config.swatchClass}">
                            <div class="overlay-item-head">
                              <div class="overlay-item-title">
                                <span class="swatch"></span>
                                <strong>${config.label}</strong>
                                ${item.extra ? `<span class="type-pill">附加小周期 ${itemIndex + 1}</span>` : `<span class="type-pill">默认小周期</span>`}
                              </div>
                              <div class="overlay-item-actions">
                                ${item.extra ? `<button class="ghost-danger" type="button" data-action="remove-item" data-group-id="${group.id}" data-item-id="${item.id}">删除</button>` : ""}
                                <button class="ghost-subtle" type="button" data-action="toggle-item" data-group-id="${group.id}" data-item-id="${item.id}">
                                  ${item.collapsed ? "展开小周期" : "折叠小周期"}
                                </button>
                              </div>
                            </div>
                            ${
                              item.collapsed
                                ? ""
                                : `
                                  <div class="overlay-item-grid">
                                    <label>
                                      <span>开始日期</span>
                                      <input
                                        type="date"
                                        value="${escapeAttribute(item.startDate)}"
                                        min="${escapeAttribute(minAttr)}"
                                        max="${escapeAttribute(maxAttr)}"
                                        data-field="startDate"
                                        data-group-id="${group.id}"
                                        data-item-id="${item.id}"
                                      />
                                    </label>
                                    <label>
                                      <span>截止日期</span>
                                      <input
                                        type="date"
                                        value="${escapeAttribute(item.endDate)}"
                                        min="${escapeAttribute(minAttr)}"
                                        max="${escapeAttribute(maxAttr)}"
                                        data-field="endDate"
                                        data-group-id="${group.id}"
                                        data-item-id="${item.id}"
                                      />
                                    </label>
                                    <label class="overlay-note-field">
                                      <span>说明</span>
                                      <input
                                        type="text"
                                        maxlength="40"
                                        placeholder="${escapeAttribute(config.placeholder)}"
                                        value="${escapeAttribute(item.note)}"
                                        data-field="note"
                                        data-group-id="${group.id}"
                                        data-item-id="${item.id}"
                                      />
                                    </label>
                                  </div>
                                `
                            }
                          </article>
                        `;
                      })
                      .join("")}
                  </div>
                  <div class="overlay-add-row">
                    <select data-field="nextType" data-group-id="${group.id}">
                      ${BASE_CYCLE_KEYS.map((key) => `<option value="${key}" ${group.nextType === key ? "selected" : ""}>${CYCLE_CONFIGS[key].label}</option>`).join("")}
                    </select>
                    <button class="ghost-button" type="button" data-action="add-item" data-group-id="${group.id}" ${canAddItem ? "" : "disabled"}>
                      添加小周期
                    </button>
                    <span class="toolbar-note">每套大周期最多 12 个小周期，其中附加小周期最多 8 个。</span>
                  </div>
                </div>
              `
          }
        </section>
      `;
    })
    .join("");

  const canAddGroup = overlayState.length < MAX_LARGE_CYCLES;
  document.getElementById("add-group-button").disabled = !canAddGroup;
  overlayLimitEl.textContent = canAddGroup
    ? `当前 ${overlayState.length} / ${MAX_LARGE_CYCLES} 套大周期。`
    : `已达到上限：${MAX_LARGE_CYCLES} 套大周期。`;
}

function populateSavedConfigOptions() {
  savedConfigsSelectEl.innerHTML = ['<option value="">请选择已保存配置</option>']
    .concat(
      savedConfigs.map(
        (config) =>
          `<option value="${escapeAttribute(config.id)}">${escapeAttribute(config.fileName)} · ${escapeAttribute(config.updatedAt.slice(0, 10))}</option>`,
      ),
    )
    .join("");
}

async function refreshSavedConfigs(selectedId = "") {
  try {
    const response = await fetch("/api/configs");
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "读取配置列表失败。");
    }

    savedConfigs = payload.configs || [];
    populateSavedConfigOptions();
    if (selectedId) {
      savedConfigsSelectEl.value = selectedId;
    }
  } catch (error) {
    setStatus(error.message, true);
  }
}

function resolveQueryParameters(applyToInputs = true) {
  const symbol = String(symbolInput.value || "").trim().toUpperCase();
  const resolvedEndDate = String(endDateInput.value || "") || getDefaultEndDateText();
  const resolvedStartDate = String(startDateInput.value || "") || getDefaultStartDateText(resolvedEndDate);
  const interval = String(intervalInput.value || "1d") || "1d";

  if (applyToInputs) {
    endDateInput.value = resolvedEndDate;
    startDateInput.value = resolvedStartDate;
    intervalInput.value = interval;
    symbolInput.value = symbol;
  }

  return {
    symbol,
    startDate: resolvedStartDate,
    endDate: resolvedEndDate,
    interval,
  };
}

function collectCurrentConfig() {
  const query = resolveQueryParameters(true);
  return {
    symbol: query.symbol,
    stockName: latestStockName || latestSymbol || query.symbol,
    startDate: query.startDate,
    endDate: query.endDate,
    interval: query.interval,
    overlayState: cloneOverlayState(overlayState),
  };
}

async function saveCurrentConfig() {
  const config = collectCurrentConfig();
  if (!config.symbol) {
    setStatus("保存前请先填写股票代码。", true);
    return;
  }

  try {
    const response = await fetch("/api/configs/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(config),
    });
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || "保存配置失败。");
    }

    await refreshSavedConfigs(payload.config.id);
    setStatus(`配置已保存为 ${payload.config.fileName}，后续再次保存会覆盖同名配置。`);
  } catch (error) {
    setStatus(error.message, true);
  }
}

async function loadSelectedConfig() {
  const configId = savedConfigsSelectEl.value;
  if (!configId) {
    setStatus("请先从下拉框选择一个已保存配置。", true);
    return;
  }

  try {
    const response = await fetch(`/api/configs/${encodeURIComponent(configId)}`);
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "读取配置失败。");
    }

    const { config } = payload;
    symbolInput.value = config.symbol || "";
    startDateInput.value = config.startDate || "";
    endDateInput.value = config.endDate || "";
    intervalInput.value = config.interval || "1d";
    overlayState = normalizeOverlayState(config.overlayState);
    renderOverlayEditor();
    setStatus(`已载入配置 ${config.fileName}，正在刷新图表...`);
    await loadChart();
  } catch (error) {
    setStatus(error.message, true);
  }
}

function updateItem(groupId, itemId, field, value) {
  overlayState = overlayState.map((group) => {
    if (group.id !== groupId) {
      return group;
    }
    return {
      ...group,
      items: group.items.map((item) => (item.id === itemId ? { ...item, [field]: value } : item)),
    };
  });
}

function updateGroup(groupId, field, value) {
  overlayState = overlayState.map((group) => (group.id === groupId ? { ...group, [field]: value } : group));
}

function handleOverlayClick(event) {
  const button = event.target.closest("[data-action]");
  if (!button) {
    return;
  }

  const action = button.dataset.action;
  const groupId = Number(button.dataset.groupId || 0);
  const itemId = Number(button.dataset.itemId || 0);

  if (action === "add-item") {
    overlayState = overlayState.map((group) => {
      if (group.id !== groupId) {
        return group;
      }
      const extraItemsCount = group.items.filter((item) => item.extra).length;
      if (group.items.length >= MAX_SMALL_CYCLE_TOTAL || extraItemsCount >= MAX_EXTRA_SMALL_CYCLES) {
        return group;
      }
      return {
        ...group,
        items: [...group.items, createSmallCycle(group.nextType, true)],
      };
    });
  }

  if (action === "toggle-group") {
    overlayState = overlayState.map((group) =>
      group.id === groupId ? { ...group, collapsed: !group.collapsed } : group,
    );
  }

  if (action === "toggle-item") {
    overlayState = overlayState.map((group) => {
      if (group.id !== groupId) {
        return group;
      }
      return {
        ...group,
        items: group.items.map((item) => (item.id === itemId ? { ...item, collapsed: !item.collapsed } : item)),
      };
    });
  }

  if (action === "remove-group" && overlayState.length > 1) {
    overlayState = overlayState.filter((group) => group.id !== groupId);
  }

  if (action === "remove-item") {
    overlayState = overlayState.map((group) => {
      if (group.id !== groupId) {
        return group;
      }
      return {
        ...group,
        items: group.items.filter((item) => item.id !== itemId),
      };
    });
  }

  renderOverlayEditor();
  redrawWithOverlays();
}

function handleOverlayInput(event) {
  const target = event.target;
  const groupId = Number(target.dataset.groupId || 0);
  const itemId = Number(target.dataset.itemId || 0);
  const field = target.dataset.field;

  if (field && groupId && itemId) {
    updateItem(groupId, itemId, field, target.value);
    redrawWithOverlays();
    return;
  }

  if (field === "nextType" && groupId) {
    updateGroup(groupId, "nextType", target.value);
  }
}

function wrapNoteText(text, maxCharsPerLine = 6) {
  const chars = [...String(text || "").trim()];
  const lines = [];
  for (let index = 0; index < chars.length; index += maxCharsPerLine) {
    lines.push(chars.slice(index, index + maxCharsPerLine).join(""));
  }
  return lines;
}

function flattenOverlayState() {
  const ranges = [];
  let hasInvalidRange = false;

  overlayState.forEach((group, groupIndex) => {
    group.items.forEach((item, itemIndex) => {
      const config = CYCLE_CONFIGS[item.type];
      const hasAnyDate = Boolean(item.startDate || item.endDate);
      const isInvalid =
        (item.startDate && !item.endDate) ||
        (!item.startDate && item.endDate) ||
        (item.startDate && item.endDate && item.startDate > item.endDate);

      if (isInvalid) {
        hasInvalidRange = true;
        return;
      }

      if (!item.startDate || !item.endDate) {
        if (hasAnyDate) {
          hasInvalidRange = true;
        }
        return;
      }

      ranges.push({
        ...config,
        startDate: item.startDate,
        endDate: item.endDate,
        note: item.note.trim(),
        groupIndex,
        itemIndex,
      });
    });
  });

  return { ranges, hasInvalidRange };
}

function assignLanes(items) {
  const lanes = [];
  const assigned = [];

  items.forEach((item) => {
    let laneIndex = 0;
    while (laneIndex < lanes.length && item.boxLeft <= lanes[laneIndex].lastRight + 10) {
      laneIndex += 1;
    }

    if (!lanes[laneIndex]) {
      lanes[laneIndex] = { lastRight: item.boxRight, maxHeight: item.boxHeight };
    } else {
      lanes[laneIndex].lastRight = item.boxRight;
      lanes[laneIndex].maxHeight = Math.max(lanes[laneIndex].maxHeight, item.boxHeight);
    }

    assigned.push({ ...item, laneIndex });
  });

  const laneOffsets = [];
  let offset = 0;
  lanes.forEach((lane, index) => {
    laneOffsets[index] = offset;
    offset += lane.maxHeight + 8;
  });

  return assigned.map((item) => ({ ...item, laneOffset: laneOffsets[item.laneIndex] }));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function clampViewport() {
  const total = latestCandles.length;
  if (!total) {
    viewport.offset = 0;
    viewport.visibleCount = 0;
    viewport.yZoom = 1;
    return;
  }

  viewport.visibleCount = clamp(viewport.visibleCount || total, Math.min(MIN_VISIBLE_CANDLES, total), total);
  viewport.offset = clamp(viewport.offset || 0, 0, Math.max(0, total - viewport.visibleCount));
  viewport.yZoom = clamp(viewport.yZoom || 1, 0.6, 6);
}

function resetViewport() {
  const total = latestCandles.length;
  if (!total) {
    viewport = { offset: 0, visibleCount: 0, yZoom: 1 };
    return;
  }

  const initialVisibleCount = total > 140 ? 140 : total;
  viewport = {
    offset: Math.max(0, total - initialVisibleCount),
    visibleCount: initialVisibleCount,
    yZoom: 1,
  };
}

function buildVisibleIndexes(total, offset, visibleCount) {
  const startIndex = Math.max(0, Math.floor(offset));
  const endIndex = Math.min(total - 1, Math.ceil(offset + visibleCount));
  const indexes = [];

  for (let index = startIndex; index <= endIndex; index += 1) {
    const candleStart = index;
    const candleEnd = index + 1;
    if (candleEnd < offset || candleStart > offset + visibleCount) {
      continue;
    }
    indexes.push(index);
  }

  return indexes;
}

function buildVisibleLabelIndexes(total, offset, visibleCount) {
  if (!total) {
    return [];
  }

  const desiredLabels = Math.min(6, Math.max(2, Math.floor(visibleCount)));
  const indexes = [];
  for (let step = 0; step < desiredLabels; step += 1) {
    const ratio = desiredLabels === 1 ? 0 : step / (desiredLabels - 1);
    const index = clamp(Math.round(offset + ratio * Math.max(visibleCount - 1, 0)), 0, total - 1);
    indexes.push(index);
  }

  return [...new Set(indexes)];
}

function indexToX(index, marginLeft, candleGap, offset) {
  return marginLeft + ((index + 0.5) - offset) * candleGap;
}

function findRangeIndexes(candles, startDate, endDate) {
  let startIndex = -1;
  let endIndex = -1;

  candles.forEach((candle, index) => {
    if (candle.date >= startDate && candle.date <= endDate) {
      if (startIndex === -1) {
        startIndex = index;
      }
      endIndex = index;
    }
  });

  return { startIndex, endIndex };
}

function buildOverlaySegments(candles, overlayRanges, geometry) {
  return overlayRanges
    .map((range) => {
      const { startIndex, endIndex } = findRangeIndexes(candles, range.startDate, range.endDate);
      if (startIndex === -1 || endIndex === -1) {
        return null;
      }

      const rawLeft = geometry.margin.left + (startIndex - geometry.offset) * geometry.candleGap;
      const rawRight = geometry.margin.left + (endIndex + 1 - geometry.offset) * geometry.candleGap;
      const left = clamp(rawLeft, geometry.margin.left, geometry.margin.left + geometry.chartWidth);
      const right = clamp(rawRight, geometry.margin.left, geometry.margin.left + geometry.chartWidth);

      if (right <= left) {
        return null;
      }

      return {
        ...range,
        left,
        right,
        center: (left + right) / 2,
        width: right - left,
        top: geometry.margin.top,
        bottom: geometry.margin.top + geometry.chartHeight,
      };
    })
    .filter(Boolean);
}

function drawOverlayBands(segments, geometry) {
  segments.forEach((segment) => {
    ctx.fillStyle = segment.fill;
    ctx.fillRect(segment.left, segment.top, segment.width, geometry.chartHeight);

    ctx.strokeStyle = segment.stroke;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(segment.left, segment.top);
    ctx.lineTo(segment.left, segment.bottom);
    ctx.moveTo(segment.right, segment.top);
    ctx.lineTo(segment.right, segment.bottom);
    ctx.stroke();
  });
}

function drawOverlayNotes(segments, geometry) {
  ctx.save();
  ctx.font = "12px Segoe UI";
  ctx.textAlign = "center";
  ctx.fillStyle = "rgba(19, 35, 45, 0.82)";

  const noteBoxes = assignLanes(
    segments
      .filter((segment) => segment.note)
      .map((segment) => {
        const lines = wrapNoteText(segment.note);
        const maxLineWidth = Math.max(...lines.map((line) => ctx.measureText(line).width), 0);
        const boxWidth = Math.max(Math.min(segment.width, 180), maxLineWidth + 16);
        const boxHeight = lines.length * 14;
        return {
          ...segment,
          lines,
          boxWidth,
          boxHeight,
          boxLeft: segment.center - boxWidth / 2,
          boxRight: segment.center + boxWidth / 2,
        };
      })
      .sort((a, b) => a.boxLeft - b.boxLeft),
  );

  noteBoxes.forEach((noteBox) => {
    const baseY = geometry.margin.top - 14 - noteBox.laneOffset;
    noteBox.lines.forEach((line, index) => {
      const y = baseY - (noteBox.lines.length - 1 - index) * 14;
      ctx.fillText(line, noteBox.center, y);
    });
  });

  ctx.restore();
}

function drawOverlayLabels(segments, geometry) {
  ctx.save();
  ctx.font = "bold 14px Segoe UI";
  ctx.textAlign = "center";

  const labelBoxes = assignLanes(
    segments
      .map((segment) => {
        const textWidth = ctx.measureText(segment.label).width;
        const boxWidth = Math.max(Math.min(segment.width, 180), textWidth + 18);
        return {
          ...segment,
          boxWidth,
          boxHeight: 18,
          boxLeft: segment.center - boxWidth / 2,
          boxRight: segment.center + boxWidth / 2,
        };
      })
      .sort((a, b) => a.boxLeft - b.boxLeft),
  );

  labelBoxes.forEach((labelBox) => {
    ctx.fillStyle = labelBox.stroke;
    const y = geometry.margin.top + geometry.chartHeight + 50 + labelBox.laneOffset;
    ctx.fillText(labelBox.label, labelBox.center, y);
  });

  ctx.restore();
}

function drawChart(candles, overlayRanges = []) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const width = canvas.width;
  const height = canvas.height;
  const margin = { top: 118, right: 84, bottom: 146, left: 24 };
  const chartWidth = width - margin.left - margin.right;
  const chartHeight = height - margin.top - margin.bottom;

  ctx.fillStyle = "#fbfdfd";
  ctx.fillRect(0, 0, width, height);

  if (!candles.length) {
    chartGeometry = null;
    drawEmptyState("没有可显示的数据");
    return { renderedOverlayCount: 0 };
  }

  clampViewport();
  const candleGap = chartWidth / viewport.visibleCount;
  const visibleIndexes = buildVisibleIndexes(candles.length, viewport.offset, viewport.visibleCount);
  const visibleCandles = visibleIndexes.map((index) => candles[index]);

  const highs = visibleCandles.map((item) => item.high);
  const lows = visibleCandles.map((item) => item.low);
  const rawMaxPrice = Math.max(...highs);
  const rawMinPrice = Math.min(...lows);
  const basePadding = (rawMaxPrice - rawMinPrice || 1) * 0.08;
  const paddedMax = rawMaxPrice + basePadding;
  const paddedMin = Math.max(0, rawMinPrice - basePadding);
  const centerPrice = (paddedMax + paddedMin) / 2;
  const halfRange = Math.max((paddedMax - paddedMin) / 2 / viewport.yZoom, 1);
  const topPrice = centerPrice + halfRange;
  const bottomPrice = Math.max(0, centerPrice - halfRange);

  const priceToY = (price) => {
    const ratio = (price - bottomPrice) / (topPrice - bottomPrice || 1);
    return margin.top + chartHeight - ratio * chartHeight;
  };

  ctx.strokeStyle = "rgba(19, 35, 45, 0.12)";
  ctx.lineWidth = 1;
  ctx.font = "14px Segoe UI";
  ctx.fillStyle = "#607079";
  ctx.textAlign = "left";

  for (let step = 0; step <= 5; step += 1) {
    const price = bottomPrice + ((topPrice - bottomPrice) * step) / 5;
    const y = margin.top + chartHeight - (chartHeight * step) / 5;
    ctx.beginPath();
    ctx.moveTo(margin.left, y);
    ctx.lineTo(width - margin.right + 8, y);
    ctx.stroke();
    ctx.fillText(price.toFixed(2), width - margin.right + 16, y + 4);
  }

  chartGeometry = {
    margin,
    chartWidth,
    chartHeight,
    candleGap,
    offset: viewport.offset,
    visibleCount: viewport.visibleCount,
    totalCandles: candles.length,
  };

  const segments = buildOverlaySegments(candles, overlayRanges, chartGeometry);
  drawOverlayBands(segments, chartGeometry);

  const candleWidth = Math.max(3, Math.min(18, candleGap * 0.62));

  visibleIndexes.forEach((index) => {
    const candle = candles[index];
    const x = indexToX(index, margin.left, candleGap, viewport.offset);
    const openY = priceToY(candle.open);
    const closeY = priceToY(candle.close);
    const highY = priceToY(candle.high);
    const lowY = priceToY(candle.low);
    const isUp = candle.close >= candle.open;

    ctx.strokeStyle = isUp ? "#bb3e03" : "#0a9396";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, highY);
    ctx.lineTo(x, lowY);
    ctx.stroke();

    const bodyY = Math.min(openY, closeY);
    const bodyHeight = Math.max(2, Math.abs(openY - closeY));
    ctx.fillStyle = isUp ? "#bb3e03" : "#0a9396";
    ctx.fillRect(x - candleWidth / 2, bodyY, candleWidth, bodyHeight);
  });

  drawOverlayNotes(segments, chartGeometry);

  ctx.fillStyle = "#607079";
  ctx.textAlign = "center";
  buildVisibleLabelIndexes(candles.length, viewport.offset, viewport.visibleCount).forEach((index) => {
    const x = indexToX(index, margin.left, candleGap, viewport.offset);
    if (x < margin.left || x > margin.left + chartWidth) {
      return;
    }
    ctx.fillText(candles[index].date, x, margin.top + chartHeight + 22);
  });

  drawOverlayLabels(segments, chartGeometry);
  updateScrollbarUI();
  return { renderedOverlayCount: segments.length };
}

function updateScrollbarUI() {
  if (!latestCandles.length || !viewport.visibleCount) {
    chartScrollbarThumbEl.style.width = "100%";
    chartScrollbarThumbEl.style.left = "0%";
    return;
  }

  const total = latestCandles.length;
  const thumbPercent = clamp((viewport.visibleCount / total) * 100, 8, 100);
  const leftRatio = total <= viewport.visibleCount ? 0 : viewport.offset / (total - viewport.visibleCount);
  chartScrollbarThumbEl.style.width = `${thumbPercent}%`;
  chartScrollbarThumbEl.style.left = `${leftRatio * (100 - thumbPercent)}%`;
}

async function loadChart() {
  const query = resolveQueryParameters(true);
  if (!query.symbol) {
    setStatus("请先填写股票代码。", true);
    return;
  }

  if (query.startDate > query.endDate) {
    setStatus("开始日期不能晚于截止日期。", true);
    return;
  }

  setStatus("正在加载行情数据...");

  try {
    const queryString = new URLSearchParams(query);
    const response = await fetch(`/api/stock?${queryString.toString()}`);
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || "查询失败。");
    }

    latestCandles = payload.candles;
    latestSymbol = payload.symbol;
    latestStockName = payload.stockName || payload.symbol;
    latestQueryRange = { startDate: query.startDate, endDate: query.endDate };
    resetViewport();
    setOverlayEnabled(true);
    updateMeta(payload.symbol, payload.candles);
    redrawWithOverlays();
  } catch (error) {
    latestCandles = [];
    latestSymbol = "";
    latestStockName = "";
    latestQueryRange = null;
    viewport = { offset: 0, visibleCount: 0, yZoom: 1 };
    setOverlayEnabled(false);
    updateMeta("-", []);
    drawEmptyState("数据加载失败");
    setStatus(error.message, true);
  }
}

function redrawWithOverlays() {
  if (!latestCandles.length) {
    return;
  }

  const { ranges, hasInvalidRange } = flattenOverlayState();
  const { renderedOverlayCount } = drawChart(latestCandles, ranges);

  if (hasInvalidRange) {
    setStatus(`已加载 ${latestSymbol} 的 ${latestCandles.length} 条 K 线数据。部分周期日期不完整或顺序错误，已忽略。`, true);
    return;
  }

  setStatus(
    `已加载 ${latestSymbol} 的 ${latestCandles.length} 条 K 线数据，并显示 ${renderedOverlayCount} 段周期遮罩。可拖动图表或滚动条平移，滚轮缩放。`,
  );
}

function isPointInsideChart(clientX, clientY) {
  if (!chartGeometry) {
    return false;
  }

  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const x = (clientX - rect.left) * scaleX;
  const y = (clientY - rect.top) * scaleY;

  return (
    x >= chartGeometry.margin.left &&
    x <= chartGeometry.margin.left + chartGeometry.chartWidth &&
    y >= chartGeometry.margin.top &&
    y <= chartGeometry.margin.top + chartGeometry.chartHeight
  );
}

function handleCanvasMouseDown(event) {
  if (!latestCandles.length || !chartGeometry || !isPointInsideChart(event.clientX, event.clientY)) {
    return;
  }

  panState = {
    startX: event.clientX,
    startOffset: viewport.offset,
  };
}

function handleDocumentMouseMove(event) {
  if (panState && chartGeometry) {
    const deltaX = event.clientX - panState.startX;
    viewport.offset = clamp(
      panState.startOffset - deltaX / chartGeometry.candleGap,
      0,
      Math.max(0, latestCandles.length - viewport.visibleCount),
    );
    redrawWithOverlays();
  }

  if (scrollbarDragState && latestCandles.length > viewport.visibleCount) {
    const trackRect = chartScrollbarEl.getBoundingClientRect();
    const thumbRect = chartScrollbarThumbEl.getBoundingClientRect();
    const trackWidth = trackRect.width;
    const thumbWidth = thumbRect.width;
    const rawLeft = scrollbarDragState.startLeft + (event.clientX - scrollbarDragState.startX);
    const clampedLeft = clamp(rawLeft, 0, trackWidth - thumbWidth);
    const ratio = clampedLeft / Math.max(trackWidth - thumbWidth, 1);
    viewport.offset = ratio * (latestCandles.length - viewport.visibleCount);
    redrawWithOverlays();
  }
}

function handleDocumentMouseUp() {
  panState = null;
  scrollbarDragState = null;
}

function handleCanvasWheel(event) {
  if (!latestCandles.length || !chartGeometry || !isPointInsideChart(event.clientX, event.clientY)) {
    return;
  }

  event.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const mouseX = ((event.clientX - rect.left) / rect.width) * canvas.width;
  const ratio = clamp((mouseX - chartGeometry.margin.left) / chartGeometry.chartWidth, 0, 1);
  const centerIndex = viewport.offset + ratio * viewport.visibleCount;
  const zoomIn = event.deltaY < 0;
  const nextVisibleCount = clamp(
    zoomIn ? viewport.visibleCount / ZOOM_STEP : viewport.visibleCount * ZOOM_STEP,
    Math.min(MIN_VISIBLE_CANDLES, latestCandles.length),
    latestCandles.length,
  );

  viewport.visibleCount = nextVisibleCount;
  viewport.yZoom = clamp(zoomIn ? viewport.yZoom * ZOOM_STEP : viewport.yZoom / ZOOM_STEP, 0.6, 6);
  viewport.offset = clamp(
    centerIndex - ratio * viewport.visibleCount,
    0,
    Math.max(0, latestCandles.length - viewport.visibleCount),
  );

  redrawWithOverlays();
}

function handleScrollbarMouseDown(event) {
  if (!latestCandles.length || viewport.visibleCount >= latestCandles.length) {
    return;
  }

  const trackRect = chartScrollbarEl.getBoundingClientRect();
  const thumbRect = chartScrollbarThumbEl.getBoundingClientRect();

  if (event.target === chartScrollbarThumbEl) {
    scrollbarDragState = {
      startX: event.clientX,
      startLeft: thumbRect.left - trackRect.left,
    };
    return;
  }

  const thumbWidth = thumbRect.width;
  const desiredLeft = clamp(event.clientX - trackRect.left - thumbWidth / 2, 0, trackRect.width - thumbWidth);
  const ratio = desiredLeft / Math.max(trackRect.width - thumbWidth, 1);
  viewport.offset = ratio * (latestCandles.length - viewport.visibleCount);
  redrawWithOverlays();
}

function handleResetView() {
  if (!latestCandles.length) {
    return;
  }
  resetViewport();
  redrawWithOverlays();
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  loadChart();
});

overlayForm.addEventListener("click", handleOverlayClick);
overlayForm.addEventListener("input", handleOverlayInput);
saveConfigButtonEl.addEventListener("click", saveCurrentConfig);
loadConfigButtonEl.addEventListener("click", loadSelectedConfig);
resetViewButtonEl.addEventListener("click", handleResetView);

document.getElementById("add-group-button").addEventListener("click", () => {
  if (overlayState.length >= MAX_LARGE_CYCLES) {
    return;
  }
  overlayState = [...overlayState, createLargeCycle()];
  renderOverlayEditor();
  redrawWithOverlays();
});

canvas.addEventListener("mousedown", handleCanvasMouseDown);
canvas.addEventListener("wheel", handleCanvasWheel, { passive: false });
chartScrollbarEl.addEventListener("mousedown", handleScrollbarMouseDown);
document.addEventListener("mousemove", handleDocumentMouseMove);
document.addEventListener("mouseup", handleDocumentMouseUp);
