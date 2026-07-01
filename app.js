const STORAGE_KEY = "seguimientoTapiceria.tsv";
const SHEET_CSV_URL = "https://docs.google.com/spreadsheets/d/1cTiPxMNsX_2w_bCanWtry-xHGkot4z5MmaqORIkudW4/export?format=csv&gid=0";
const SHEET_GVIZ_URL = "https://docs.google.com/spreadsheets/d/1cTiPxMNsX_2w_bCanWtry-xHGkot4z5MmaqORIkudW4/gviz/tq?tqx=out:json&gid=0";
const SYNC_EVERY_MS = 3 * 60 * 1000;
const TODAY = new Date();
TODAY.setHours(0, 0, 0, 0);

const els = {
  todayLabel: document.querySelector("#todayLabel"),
  overdueCount: document.querySelector("#overdueCount"),
  soonCount: document.querySelector("#soonCount"),
  pendingCount: document.querySelector("#pendingCount"),
  deliveredCount: document.querySelector("#deliveredCount"),
  searchInput: document.querySelector("#searchInput"),
  deliveryFilter: document.querySelector("#deliveryFilter"),
  productionFilter: document.querySelector("#productionFilter"),
  cityFilter: document.querySelector("#cityFilter"),
  viewButtons: [...document.querySelectorAll(".view-button")],
  clearFilters: document.querySelector("#clearFilters"),
  syncStatus: document.querySelector("#syncStatus"),
  syncNow: document.querySelector("#syncNow"),
  exportCsv: document.querySelector("#exportCsv"),
  printView: document.querySelector("#printView"),
  pasteArea: document.querySelector("#pasteArea"),
  loadPaste: document.querySelector("#loadPaste"),
  resetData: document.querySelector("#resetData"),
  resultTitle: document.querySelector("#resultTitle"),
  resultCount: document.querySelector("#resultCount"),
  citySummary: document.querySelector("#citySummary"),
  ordersBody: document.querySelector("#ordersBody"),
};

let orders = [];
let activeRisk = "all";

function cleanText(value) {
  return String(value || "")
    .replace(/Ã‘/g, "Ñ")
    .replace(/Ã±/g, "ñ")
    .replace(/Ã“N/g, "ÓN")
    .replace(/Ã“/g, "Ó")
    .replace(/Ã‰/g, "É")
    .replace(/Ã /g, "Á")
    .replace(/Â°/g, "°")
    .replace(/Â/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseDate(value) {
  const text = cleanText(value);
  const match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return null;
  const [, d, m, y] = match.map(Number);
  const date = new Date(y, m - 1, d);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(date) {
  if (!date) return "";
  return date.toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function formatDateForSheet(date) {
  if (!date) return "";
  return `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()}`;
}

function daysBetween(a, b) {
  return Math.ceil((a.getTime() - b.getTime()) / 86400000);
}

function parseDelimited(text) {
  const source = String(text || "").replace(/^\uFEFF/, "");
  const delimiter = source.slice(0, source.indexOf("\n") > -1 ? source.indexOf("\n") : source.length).includes("\t") ? "\t" : ",";
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    const next = source[i + 1];

    if (char === '"' && quoted && next === '"') {
      cell += '"';
      i += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === delimiter && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }

  row.push(cell);
  rows.push(row);
  return rows.filter((cols) => cols.some((value) => cleanText(value)));
}

function parseTsv(text) {
  const rows = parseDelimited(text);

  const dataRows = rows.slice(1);
  return dataRows
    .map((cols, index) => {
      const order = cleanText(cols[0]);
      const city = cleanText(cols[3]);
      const production = cleanText(cols[4]);
      const type = cleanText(cols[5]);
      const start = parseDate(cols[6]);
      const productionIn = parseDate(cols[7]);
      const deadline = parseDate(cols[8]);
      const delivery = cleanText(cols[9]);
      const note = cleanText(cols[11]);
      const week = cleanText(cols[12]);
      const finished = parseDate(cols[13]);
      const delivered = parseDate(cols[14]);
      const plazo = Number(cleanText(cols[2])) || null;
      return {
        id: `${order}-${index}`,
        order,
        upholstery: cleanText(cols[1]),
        plazo,
        city,
        production,
        type,
        start,
        productionIn,
        deadline,
        delivery,
        note,
        week,
        finished,
        delivered,
      };
    })
    .filter((row) => row.order || row.city || row.production || row.delivery)
    .filter((row) => row.order || row.deadline || row.note);
}

function riskFor(order) {
  const delivered = /ENTREGADO/i.test(order.delivery) || order.delivered;
  if (delivered) return "delivered";
  if (!order.deadline) return "missing";
  const days = daysBetween(order.deadline, TODAY);
  if (days < 0) return "overdue";
  if (days <= 7) return "soon";
  return "normal";
}

function needsFactoryClaim(order) {
  if (riskFor(order) === "delivered") return false;
  const text = `${order.production} ${order.delivery} ${order.note}`;
  return riskFor(order) === "overdue"
    || /FALTA|DEBE|REPLANIFICAR|PAUSADA|NO ENTRO|ESPERANDO/i.test(text);
}

function priorityFor(order) {
  const risk = riskFor(order);
  if (risk === "delivered") return { key: "delivered", label: "Entregada" };
  if (risk === "overdue") return { key: "overdue", label: "Vencida" };
  if (needsFactoryClaim(order)) return { key: "factory", label: "Reclamar" };
  if (risk === "soon") return { key: "soon", label: "Urgente" };
  if (risk === "missing") return { key: "missing", label: "Revisar" };
  return { key: "normal", label: "Normal" };
}

function optionList(values, label) {
  const unique = [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
  return [`<option value="all">${label}</option>`, ...unique.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`)].join("");
}

function refreshFilters() {
  els.deliveryFilter.innerHTML = optionList(orders.map((o) => o.delivery), "Todas");
  els.productionFilter.innerHTML = optionList(orders.map((o) => o.production), "Todas");
  els.cityFilter.innerHTML = optionList(orders.map((o) => o.city), "Todas");
}

function activeOrders() {
  const search = cleanText(els.searchInput.value).toLowerCase();
  const delivery = els.deliveryFilter.value;
  const production = els.productionFilter.value;
  const city = els.cityFilter.value;
  const risk = activeRisk;

  return orders.filter((order) => {
    const haystack = [order.order, order.city, order.production, order.delivery, order.type, order.note].join(" ").toLowerCase();
    if (search && !haystack.includes(search)) return false;
    if (delivery !== "all" && order.delivery !== delivery) return false;
    if (production !== "all" && order.production !== production) return false;
    if (city !== "all" && order.city !== city) return false;
    const currentRisk = riskFor(order);
    if (risk === "overdue" && currentRisk !== "overdue") return false;
    if (risk === "soon" && currentRisk !== "soon") return false;
    if (risk === "missing" && currentRisk !== "missing") return false;
    if (risk === "factory" && !needsFactoryClaim(order)) return false;
    return true;
  });
}

function renderMetrics() {
  const risks = orders.map(riskFor);
  els.overdueCount.textContent = risks.filter((r) => r === "overdue").length;
  els.soonCount.textContent = risks.filter((r) => r === "soon").length;
  els.pendingCount.textContent = orders.filter((o) => !/ENTREGADO/i.test(o.delivery) && !o.delivered).length;
  els.deliveredCount.textContent = orders.filter((o) => /ENTREGADO/i.test(o.delivery) || o.delivered).length;
}

function renderTable() {
  const visible = activeOrders().sort((a, b) => {
    const priorityRank = { overdue: 0, factory: 1, soon: 2, missing: 3, normal: 4, delivered: 5 };
    const diff = priorityRank[priorityFor(a).key] - priorityRank[priorityFor(b).key];
    if (diff) return diff;
    return (a.deadline?.getTime() || 9999999999999) - (b.deadline?.getTime() || 9999999999999);
  });

  els.resultCount.textContent = `${visible.length} de ${orders.length}`;
  renderCitySummary(visible);
  els.ordersBody.innerHTML = visible.map(renderRow).join("");
}

function renderCitySummary(visible) {
  const counts = new Map();
  visible
    .filter((order) => riskFor(order) !== "delivered")
    .forEach((order) => counts.set(order.city || "Sin localidad", (counts.get(order.city || "Sin localidad") || 0) + 1));
  const topCities = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);
  els.citySummary.innerHTML = topCities.length
    ? topCities.map(([city, count]) => `<span class="city-chip">${escapeHtml(city)} <span>${count}</span></span>`).join("")
    : `<span class="muted">Sin pendientes para resumir.</span>`;
}

function renderRow(order) {
  const risk = riskFor(order);
  const priority = priorityFor(order);
  const days = order.deadline ? daysBetween(order.deadline, TODAY) : null;
  const daysLabel = risk === "delivered"
    ? "Entregada"
    : days === null
      ? "Sin fecha"
      : days < 0
        ? `${Math.abs(days)} dias vencida`
        : `${days} dias`;
  const dayClass = risk === "overdue" ? "danger" : risk === "soon" ? "warn" : risk === "delivered" ? "ok" : risk === "missing" ? "info" : "";

  return `
    <tr>
      <td><span class="priority ${priority.key}">${escapeHtml(priority.label)}</span></td>
      <td><span class="order">${escapeHtml(order.order || "Sin orden")}</span><div class="muted">${escapeHtml(order.upholstery || "")}</div></td>
      <td>${escapeHtml(order.city)}</td>
      <td><span class="badge ${badgeForProduction(order.production)}">${escapeHtml(order.production || "Sin dato")}</span></td>
      <td><span class="badge ${badgeForDelivery(order.delivery)}">${escapeHtml(order.delivery || "Sin dato")}</span></td>
      <td>${escapeHtml(formatDate(order.deadline) || "Sin fecha")}</td>
      <td><span class="badge ${dayClass}">${escapeHtml(daysLabel)}</span></td>
      <td>${escapeHtml(order.type)}</td>
      <td class="note">${escapeHtml(order.note)}</td>
    </tr>
  `;
}

function badgeForProduction(text) {
  if (/TERMINADO|ENTREGADO/i.test(text)) return "ok";
  if (/FALTA|PAUSADA|DEBE/i.test(text)) return "danger";
  if (/TAPIZADO|COSIDO|CORTADO|PRODUCCION|IMPRESA/i.test(text)) return "warn";
  return "info";
}

function badgeForDelivery(text) {
  if (/ENTREGADO/i.test(text)) return "ok";
  if (/REPLANIFICAR|DEBE/i.test(text)) return "danger";
  if (/REPARTO|COORDINADO/i.test(text)) return "warn";
  return "info";
}

function escapeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  })[char]);
}

function loadTsv(tsv, persist = false) {
  orders = parseTsv(tsv);
  if (persist) localStorage.setItem(STORAGE_KEY, tsv);
  refreshFilters();
  render();
}

function setSyncStatus(message, isProblem = false) {
  els.syncStatus.textContent = message;
  els.syncStatus.style.color = isProblem ? "var(--danger)" : "var(--muted)";
}

async function syncFromGoogle(showWorking = true) {
  if (showWorking) setSyncStatus("Leyendo la planilla de Google...");
  try {
    const text = await readGoogleSheet();
    const parsed = parseTsv(text);
    if (parsed.length < 2) throw new Error("La planilla no devolvio filas utiles");
    loadTsv(text, true);
    setSyncStatus(`Actualizado automaticamente: ${formatDate(new Date())} ${new Date().toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" })}. ${parsed.length} ordenes leidas.`);
  } catch (error) {
    setSyncStatus("Google no dejo copiar la planilla desde este archivo local. Si el boton Abrir planilla funciona, seguis teniendo la carga manual de respaldo.", true);
  }
}

async function readGoogleSheet() {
  try {
    return await readGoogleSheetAsScript();
  } catch (scriptError) {
    const response = await fetch(`${SHEET_CSV_URL}&cacheBust=${Date.now()}`, {
      cache: "no-store",
      credentials: "include",
    });
    if (!response.ok) throw new Error(`Google respondio ${response.status}`);
    return response.text();
  }
}

function readGoogleSheetAsScript() {
  return new Promise((resolve, reject) => {
    const previousGoogle = window.google;
    const script = document.createElement("script");
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error("Google no respondio"));
    }, 12000);

    window.google = window.google || {};
    window.google.visualization = window.google.visualization || {};
    window.google.visualization.Query = window.google.visualization.Query || {};
    window.google.visualization.Query.setResponse = (response) => {
      cleanup();
      if (response?.status === "error") {
        reject(new Error(response.errors?.[0]?.detailed_message || "Google rechazo la lectura"));
        return;
      }
      resolve(gvizResponseToTsv(response));
    };

    script.onerror = () => {
      cleanup();
      reject(new Error("Google bloqueo el script"));
    };
    script.src = `${SHEET_GVIZ_URL}&cacheBust=${Date.now()}`;
    document.head.appendChild(script);

    function cleanup() {
      window.clearTimeout(timeout);
      script.remove();
      if (previousGoogle) {
        window.google = previousGoogle;
      }
    }
  });
}

function gvizResponseToTsv(response) {
  const table = response.table;
  const headers = table.cols.map((col) => col.label || col.id || "");
  const rows = table.rows.map((row) => table.cols.map((_, index) => gvizCellToText(row.c?.[index])));
  return [headers, ...rows].map((row) => row.map(escapeForTsv).join("\t")).join("\n");
}

function gvizCellToText(cell) {
  const value = cell?.v ?? "";
  const formatted = cell?.f ?? "";
  if (value instanceof Date) return formatDateForSheet(value);
  if (typeof value === "string") {
    const dateMatch = value.match(/^Date\((\d{4}),(\d{1,2}),(\d{1,2})\)$/);
    if (dateMatch) {
      const [, y, m, d] = dateMatch.map(Number);
      return `${d}/${m + 1}/${y}`;
    }
  }
  return cleanText(formatted || value);
}

function escapeForTsv(value) {
  return String(value || "").replace(/\t/g, " ").replace(/\r?\n/g, " ");
}

function render() {
  renderMetrics();
  renderTable();
}

function bindEvents() {
  [els.searchInput, els.deliveryFilter, els.productionFilter, els.cityFilter]
    .forEach((el) => el.addEventListener("input", renderTable));

  els.viewButtons.forEach((button) => {
    button.addEventListener("click", () => {
      activeRisk = button.dataset.risk;
      els.viewButtons.forEach((item) => item.classList.toggle("active", item === button));
      renderTable();
    });
  });

  els.clearFilters.addEventListener("click", () => {
    els.searchInput.value = "";
    els.deliveryFilter.value = "all";
    els.productionFilter.value = "all";
    els.cityFilter.value = "all";
    activeRisk = "all";
    els.viewButtons.forEach((button) => button.classList.toggle("active", button.dataset.risk === "all"));
    renderTable();
  });

  els.loadPaste.addEventListener("click", () => {
    const text = els.pasteArea.value.trim();
    if (!text) return;
    loadTsv(text, true);
    els.pasteArea.value = "";
  });

  els.resetData.addEventListener("click", () => {
    localStorage.removeItem(STORAGE_KEY);
    loadTsv(window.INITIAL_TSV || "", false);
    syncFromGoogle();
  });

  els.syncNow.addEventListener("click", () => syncFromGoogle());
  els.exportCsv.addEventListener("click", exportVisibleRows);
  els.printView.addEventListener("click", () => window.print());
}

function exportVisibleRows() {
  const rows = activeOrders();
  const headers = ["Prioridad", "Orden", "Localidad", "Produccion", "Entrega", "Limite", "Dias", "Tipo", "Nota"];
  const body = rows.map((order) => {
    const days = order.deadline ? daysBetween(order.deadline, TODAY) : "";
    return [
      priorityFor(order).label,
      order.order,
      order.city,
      order.production,
      order.delivery,
      formatDate(order.deadline),
      days,
      order.type,
      order.note,
    ];
  });
  const csv = [headers, ...body].map((row) => row.map(csvCell).join(",")).join("\n");
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `seguimiento-tapiceria-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function csvCell(value) {
  return `"${String(value || "").replace(/"/g, '""')}"`;
}

els.todayLabel.textContent = `Fecha de control: ${formatDate(TODAY)}`;
bindEvents();
loadTsv(localStorage.getItem(STORAGE_KEY) || window.INITIAL_TSV || "", false);
syncFromGoogle(false);
setInterval(() => syncFromGoogle(false), SYNC_EVERY_MS);
