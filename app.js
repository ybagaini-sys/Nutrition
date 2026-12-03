
const $ = id => document.getElementById(id);

const SUPABASE_URL = window.FORME_CONFIG?.SUPABASE_URL;
const SUPABASE_ANON_KEY = window.FORME_CONFIG?.SUPABASE_PUBLISHABLE_KEY;

const TARGET_WEIGHT = 72;
const TARGET_PROTEIN = 160;
const DAILY_DEFICIT_TARGET = 450;
let garminActivityCalories = 0; // calories des séances Garmin réellement synchronisées
let garminActivityDataAvailable = false;
let dailyCalorieBudget = null;

let client = null;
let currentUser = null;
let currentProfile = null;
let currentPeriod = 7;
let nutritionTrendPeriod = 1;
let nutritionTrendRows = [];
let withingsRows = [];
let todayFoods = [];
let libraryProducts = [];
let mealPhotoDataUrl = null;
let mealPhotoRevision = 0;
let mealAnalysisItems = [];
let mealAnalysisBusy = false;

let scannerReader = null;
let scannerControls = null;
let scannerStream = null;
let scannerFrameTimer = null;
let scannerCanvas = null;
let scannedProductData = null;
let scannerBusy = false;
let scanDetected = false;
let dashboardRefreshInProgress = false;
let lastForegroundRefreshAt = 0;

/* =====================================================
   OUTILS GÉNÉRAUX
===================================================== */

function setText(id, value) {
  const el = $(id);
  if (el) el.textContent = value;
}

function showMessage(id, message, error = false) {
  const el = $(id);
  if (!el) return;
  el.textContent = message || "";
  el.classList.toggle("error", error);
}

function formatDate(value, options = {}) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("fr-CH", options).format(date);
}

function number(value, decimals = 1) {
  if (value === null || value === undefined || value === "") return "—";

  const n = Number(value);

  return Number.isFinite(n)
    ? n.toLocaleString("fr-CH", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
      })
    : "—";
}

function kg(value) {
  return value === null || value === undefined
    ? "—"
    : `${number(value)} kg`;
}

function pct(value) {
  return value === null || value === undefined
    ? "—"
    : `${number(value)} %`;
}

function getStartOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

function getStartOfWeek() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  const day = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - day);
  return d.toISOString();
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function setConnection(connected, label) {
  const badge = $("connectionBadge");
  if (!badge) return;

  badge.textContent = label;
  badge.classList.toggle("online", connected);
  badge.classList.toggle("offline", !connected);
}

function showDashboard(show) {
  $("authPanel")?.classList.toggle("hidden", show);
  $("dashboard")?.classList.toggle("hidden", !show);
}

/* =====================================================
   INITIALISATION
===================================================== */

async function init() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !window.supabase) {
    $("setupNotice")?.classList.remove("hidden");
    setConnection(false, "Configuration manquante");
    return;
  }

  client = window.supabase.createClient(
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
    {
      auth: {
        // Même clé que celle utilisée par défaut par Supabase pour ce projet :
        // conserve les sessions déjà enregistrées sur l'iPhone.
        storage: window.localStorage,
        storageKey: "sb-anppidyydcqumhwphkug-auth-token",
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    }
  );

  $("loginForm")?.addEventListener("submit", login);
  $("logoutButton")?.addEventListener("click", logout);
  $("refreshButton")?.addEventListener("click", () => loadDashboard(true, true));

  // Sur iOS/PWA, une reprise au premier plan doit relancer les données.
  // Le délai évite le double déclenchement pageshow + visibilitychange.
  const refreshOnForeground = () => {
    if (document.visibilityState === "hidden" || !currentUser) return;
    const now = Date.now();
    if (now - lastForegroundRefreshAt < 30000) return;
    lastForegroundRefreshAt = now;
    loadDashboard(false, true);
  };
  document.addEventListener("visibilitychange", refreshOnForeground);
  window.addEventListener("pageshow", refreshOnForeground);

  const backToTopButton = $("backToTop");
  const updateBackToTopVisibility = () => {
    backToTopButton?.classList.toggle("hidden", window.scrollY < 350);
  };
  window.addEventListener("scroll", updateBackToTopVisibility, { passive: true });
  backToTopButton?.addEventListener("click", () => {
    window.scrollTo({
      top: 0,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth"
    });
  });
  updateBackToTopVisibility();
  $("weightForm")?.addEventListener("submit", saveManualWeight);
  $("foodForm")?.addEventListener("submit", saveFood);
  $("saveManualFoodToLibrary")?.addEventListener("click", saveManualFoodToLibrary);
  $("mealPhotoInput")?.addEventListener("change", handleMealPhotoSelection);
  $("analyzeMealPhoto")?.addEventListener("click", analyzeMealPhoto);
  $("clearMealPhoto")?.addEventListener("click", clearMealPhoto);
  $("addMealIngredient")?.addEventListener("click", addMealIngredient);
  $("saveAnalyzedMeal")?.addEventListener("click", saveAnalyzedMeal);
  $("discardAnalyzedMeal")?.addEventListener("click", discardMealAnalysis);
  $("mealAnalysisItems")?.addEventListener("input", handleMealIngredientInput);
  $("mealAnalysisItems")?.addEventListener("click", handleMealIngredientAction);
  $("foodQuantityUnit")?.addEventListener("change", updateFoodUnitLabels);
  $("scanQuantityUnit")?.addEventListener("change", () => {
    updateScanUnitLabels();
    updateScanPreview();
  });
  updateFoodUnitLabels();
  updateScanUnitLabels();

  $("withingsConnect")?.addEventListener("click", connectWithings);
  $("withingsSync")?.addEventListener("click", syncWithings);

  $("garminSync")?.addEventListener("click", syncGarmin);
  $("recoverySync")?.addEventListener("click", syncGarmin);
  $("hevySync")?.addEventListener("click", syncHevy);

  $("startScanner")?.addEventListener("click", startScanner);
  $("stopScanner")?.addEventListener("click", stopScanner);
  $("addScannedProduct")?.addEventListener("click", addScannedProduct);
  $("cancelScannedProduct")?.addEventListener("click", cancelScannedProduct);
  $("saveScannedToLibrary")?.addEventListener("click", saveScannedToLibrary);
  $("librarySearch")?.addEventListener("input", renderFoodLibrary);
  $("libraryEditForm")?.addEventListener("submit", saveLibraryEditor);
  $("closeLibraryEditor")?.addEventListener("click", closeLibraryEditor);
  $("cancelLibraryEditor")?.addEventListener("click", closeLibraryEditor);
  $("libraryEditDialog")?.addEventListener("click", event => {
    if (event.target.id === "libraryEditDialog") closeLibraryEditor();
  });

  $("menuToggle")?.addEventListener("click", () => {
    const menu = $("mainMenu");
    const button = $("menuToggle");
    const isOpen = !menu?.classList.contains("hidden");
    menu?.classList.toggle("hidden", isOpen);
    button?.setAttribute("aria-expanded", String(!isOpen));
  });

  [
    "scanCalories",
    "scanProtein",
    "scanCarbs",
    "scanFat",
    "scanQuantity",
    "scanQuantityUnit",
    "scanNutritionBasis",
    "scanPieceWeight"
  ].forEach(id => {
    $(id)?.addEventListener("input", updateScanPreview);
  });

  document.querySelectorAll(".nutrition-trend-button").forEach(button => {
    button.addEventListener("click", async () => {
      nutritionTrendPeriod = Number(button.dataset.days);
      document.querySelectorAll(".nutrition-trend-button").forEach(item => {
        item.classList.toggle("active", item === button);
      });
      await loadNutritionTrend();
    });
  });

  document.querySelectorAll(".period-button").forEach(button => {
    button.addEventListener("click", () => {
      currentPeriod = Number(button.dataset.days);

      document.querySelectorAll(".period-button").forEach(b => {
        b.classList.toggle("active", b === button);
      });

      renderCharts();
    });
  });

  const { data, error } = await client.auth.getSession();

  if (error) {
    setConnection(false, "Erreur de connexion");
    showMessage("authMessage", error.message, true);
    return;
  }

  if (data.session) {
    currentUser = data.session.user;
    await loadDashboard(false, true);
  } else {
    showDashboard(false);
    setConnection(false, "Non connecté");
  }

  client.auth.onAuthStateChange((event, session) => {
    // Un rafraîchissement normal du jeton (TOKEN_REFRESHED) ne signifie pas
    // que l'utilisateur est déconnecté. Ne masquer l'app que si la session
    // est réellement absente ou explicitement terminée.
    currentUser = session?.user || null;

    if (session) {
      if (event === "SIGNED_IN") {
        loadDashboard(false, true);
      }
      return;
    }

    if (event === "SIGNED_OUT" || event === "INITIAL_SESSION") {
      stopScanner();
      showDashboard(false);
      setConnection(false, "Non connecté");
    }
  });
}

/* =====================================================
   AUTHENTIFICATION
===================================================== */

async function login(event) {
  event.preventDefault();

  showMessage("authMessage", "Connexion en cours…");

  const email = $("email").value.trim();
  const password = $("password").value;

  const { data, error } = await client.auth.signInWithPassword({
    email,
    password
  });

  if (error) {
    showMessage("authMessage", error.message, true);
    return;
  }

  currentUser = data.user;
  showMessage("authMessage", "Connexion réussie.");

  await loadDashboard(false, true);
}

async function logout() {
  if (!client) return;

  await stopScanner();
  await client.auth.signOut();

  currentUser = null;
  showDashboard(false);
  setConnection(false, "Non connecté");
}

/* =====================================================
   TABLEAU DE BORD
===================================================== */

async function loadDashboard(manual = false, syncGarminFirst = false) {
  if (!currentUser || !client || dashboardRefreshInProgress) return;

  dashboardRefreshInProgress = true;
  const refreshButton = $("refreshButton");
  const refreshStatus = $("refreshStatus");
  const originalButtonLabel = refreshButton?.textContent || "Actualiser";

  if (refreshButton) {
    refreshButton.disabled = true;
    if (manual) refreshButton.textContent = "Actualisation…";
  }
  if (refreshStatus) {
    refreshStatus.classList.remove("success", "partial", "error");
    refreshStatus.textContent = "Chargement des données…";
  }

  showDashboard(true);
  setConnection(true, "Connecté");

  setText("userLabel", currentUser.email || "Espace personnel");
  setText("todayLabel", formatDate(new Date(), {
    weekday: "long",
    day: "numeric",
    month: "long"
  }).toUpperCase());

  const tasks = [
    ["Profil", loadProfile],
    ["Nutrition", loadNutrition],
    ["Bibliothèque", loadFoodLibrary],
    ["Séances", loadWorkouts],
    ["Withings", loadWithings],
    ["Statut Garmin", () => loadProviderConnectionStatus("garmin")],
    ["Statut Hevy", () => loadProviderConnectionStatus("hevy")],
    ["Dépense Garmin", loadGarminDailyEnergy],
    ["Récupération Garmin", loadRecoveryMetrics]
  ];

  const syncFailures = [];

  try {
    // À chaque ouverture/reprise ou actualisation manuelle, synchroniser les
    // deux fournisseurs connectés AVANT de relire les données du tableau de bord.
    if (syncGarminFirst) {
      const providers = ["garmin", "hevy"];
      const syncResults = await Promise.allSettled(providers.map(async provider => {
        const { data: connection, error } = await client
          .from("provider_connections")
          .select("connection_status")
          .eq("user_id", currentUser.id)
          .eq("provider", provider)
          .maybeSingle();
        if (error) throw new Error(`Lecture du statut ${provider} impossible : ${error.message}`);
        if (connection?.connection_status !== "connected") return { skipped: true };
        return await runProviderSync(provider);
      }));
      syncResults.forEach((result, index) => {
        if (result.status === "rejected") {
          const provider = providers[index];
          syncFailures.push(provider);
          console.warn(`Synchronisation automatique ${provider} impossible :`, result.reason);
        }
      });
    }

    const results = await Promise.allSettled(tasks.map(([, task]) => task()));
    const successful = results.filter(result =>
      result.status === "fulfilled" && result.value !== false
    ).length;
    const total = tasks.length;
    const now = new Date();
    const timeLabel = formatDate(now, {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });

    results.forEach((result, index) => {
      if (result.status === "rejected") {
        console.error(`Actualisation ${tasks[index][0]} :`, result.reason);
      }
    });

    const syncWarning = syncFailures.length
      ? ` · ${syncFailures.map(name => name === "garmin" ? "Garmin" : "Hevy").join(" et ")} non actualisé`
      : "";
    if (successful === total && syncFailures.length === 0) {
      if (refreshStatus) {
        refreshStatus.classList.add("success");
        refreshStatus.textContent = `OK · ${timeLabel}`;
      }
    } else if (successful > 0) {
      if (refreshStatus) {
        refreshStatus.classList.add("partial");
        refreshStatus.textContent = `Partiel (${successful}/${total}) · ${timeLabel}${syncWarning}`;
      }
    } else {
      if (refreshStatus) {
        refreshStatus.classList.add("error");
        refreshStatus.textContent = `Échec de l'actualisation · ${timeLabel}`;
      }
    }
  } catch (error) {
    console.error("Erreur générale d'actualisation :", error);
    const timeLabel = formatDate(new Date(), {
      day: "2-digit", month: "2-digit", year: "numeric",
      hour: "2-digit", minute: "2-digit"
    });
    if (refreshStatus) {
      refreshStatus.classList.remove("success", "partial");
      refreshStatus.classList.add("error");
      refreshStatus.textContent = `Échec de l'actualisation · ${timeLabel}`;
    }
  } finally {
    dashboardRefreshInProgress = false;
    if (refreshButton) {
      refreshButton.disabled = false;
      refreshButton.textContent = originalButtonLabel;
    }
  }
}

/* =====================================================
   PROFIL
===================================================== */

async function loadProfile() {
  const { data, error } = await client
    .from("profiles")
    .select("*")
    .eq("user_id", currentUser.id)
    .maybeSingle();

  if (error) {
    console.error("Erreur profil", error);
    return false;
  }

  currentProfile = data || {};

  const height = Number(currentProfile.height_cm || 178);
  const dob = currentProfile.birth_date || "1980-08-04";
  const birth = new Date(`${dob}T12:00:00`);

  let age = new Date().getFullYear() - birth.getFullYear();
  const monthDiff = new Date().getMonth() - birth.getMonth();

  if (
    monthDiff < 0 ||
    (monthDiff === 0 && new Date().getDate() < birth.getDate())
  ) {
    age--;
  }

  setText("ageValue", `${age} ans`);
  setText("heightValue", `${number(height, 0)} cm`);
  setText("targetValue", `${TARGET_WEIGHT} kg`);
  setText("weightGoal", `${TARGET_WEIGHT} kg`);
  setText("proteinTarget", `Objectif : ${TARGET_PROTEIN} g`);
  if (garminActivityDataAvailable) {
    dailyCalorieBudget = Math.max(0, Math.round(getDailyBasalCalories() + garminActivityCalories - DAILY_DEFICIT_TARGET));
    renderCalorieBudget();
  }
  setText("targetCaloriesValue", dailyCalorieBudget === null ? "En attente Garmin" : `${number(dailyCalorieBudget, 0)} kcal`);
  return true;
}

/* =====================================================
   NUTRITION : CHARGEMENT
===================================================== */

async function loadNutrition() {
  const { data, error } = await client
    .from("nutrition_logs")
    .select("*")
    .eq("user_id", currentUser.id)
    .gte("consumed_at", getStartOfToday())
    .order("consumed_at", { ascending: false });

  if (error) {
    console.error("Erreur nutrition", error);

    showMessage(
      "scanSaveMessage",
      `Erreur de chargement : ${error.message}`,
      true
    );

    return false;
  }

  todayFoods = data || [];
  renderNutrition();
  await loadNutritionTrend();

  return true;
}


/* =====================================================
   HISTORIQUE CALORIQUE : JOURNÉES LOCALES COMPLÈTES
===================================================== */
function localMidnight(date) {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  return result;
}

async function loadNutritionTrend() {
  if (!client || !currentUser) return false;

  const today = localMidnight(new Date());
  const start = new Date(today);
  start.setDate(start.getDate() - (nutritionTrendPeriod - 1));
  const end = new Date(today);
  end.setDate(end.getDate() + 1);

  const pageSize = 1000;
  const allRows = [];
  let page = 0;
  let error = null;
  while (true) {
    const result = await client
      .from("nutrition_logs")
      .select("consumed_at,kcal")
      .eq("user_id", currentUser.id)
      .gte("consumed_at", start.toISOString())
      .lt("consumed_at", end.toISOString())
      .order("consumed_at", { ascending: true })
      .range(page * pageSize, (page + 1) * pageSize - 1);
    if (result.error) {
      error = result.error;
      break;
    }
    const rows = result.data || [];
    allRows.push(...rows);
    if (rows.length < pageSize) break;
    page++;
  }

  if (error) {
    console.warn("Historique calorique indisponible :", error.message);
    setText("nutritionTrendSummary", "Historique temporairement indisponible");
    const host = $("nutritionTrendChart");
    if (host) host.innerHTML = '<p class="muted">Impossible de charger les consommations.</p>';
    return false;
  }

  nutritionTrendRows = allRows;
  renderNutritionTrend(start, nutritionTrendPeriod);
  return true;
}

function renderNutritionTrend(startDate, dayCount) {
  const totals = new Map();
  (nutritionTrendRows || []).forEach(row => {
    const key = localDateKey(new Date(row.consumed_at));
    totals.set(key, (totals.get(key) || 0) + Math.max(0, Number(row.kcal) || 0));
  });

  const days = [];
  for (let index = 0; index < dayCount; index++) {
    const date = new Date(startDate);
    date.setDate(date.getDate() + index);
    const key = localDateKey(date);
    days.push({ date, key, kcal: Math.round(totals.get(key) || 0) });
  }

  const total = days.reduce((sum, day) => sum + day.kcal, 0);
  const average = days.length ? Math.round(total / days.length) : 0;
  setText(
    "nutritionTrendSummary",
    dayCount === 1 ? `${number(total, 0)} kcal consommées aujourd’hui` : `${number(average, 0)} kcal / jour en moyenne`
  );
  setText("nutritionTrendTotal", dayCount === 1 ? "Journée en cours" : `${number(total, 0)} kcal au total`);

  const host = $("nutritionTrendChart");
  if (!host) return;
  if (!nutritionTrendRows.length && dayCount !== 1) {
    host.innerHTML = '<p class="muted nutrition-trend-empty">Aucune consommation enregistrée sur cette période.</p>';
    return;
  }

  setText(
    "nutritionTrendFootnote",
    dayCount === 1
      ? "Aujourd’hui : consommation en cours de journée · Vert : objectif avec déficit · Orange : au-dessus de l’objectif · Rouge : au-dessus de la dépense estimée."
      : "Vert : objectif avec déficit · Orange : au-dessus de l’objectif · Rouge : au-dessus de la dépense estimée. Chaque point correspond à une journée complète."
  );

  const width = 640;
  const height = 112;
  const left = 4;
  const right = 4;
  const top = 8;
  const bottom = 20;
  const plotHeight = height - top - bottom;
  // Deux seuils cohérents avec le budget dynamique :
  // bas = budget autorisé après déficit ; haut = dépense estimée avant déficit.
  const lowerLimit = Number.isFinite(dailyCalorieBudget) && dailyCalorieBudget > 0
    ? dailyCalorieBudget
    : null;
  const upperLimit = lowerLimit === null ? null : lowerLimit + DAILY_DEFICIT_TARGET;
  const maxValue = Math.max(500, ...(upperLimit ? [upperLimit] : []), ...days.map(day => day.kcal));
  const coords = days.map((day, index) => {
    const x = left + (days.length === 1 ? (width - left - right) / 2 : index * (width - left - right) / (days.length - 1));
    const y = top + plotHeight - (day.kcal / maxValue) * plotHeight;
    return { x, y, day };
  });
  const line = coords.map((point, index) => `${index ? "L" : "M"}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
  const area = `${line} L${width-right},${top+plotHeight} L${left},${top+plotHeight} Z`;
  const lowerY = lowerLimit === null ? null : top + plotHeight - (lowerLimit / maxValue) * plotHeight;
  const upperY = upperLimit === null ? null : top + plotHeight - (upperLimit / maxValue) * plotHeight;
  const labelStart = formatDate(days[0].date, { day: "numeric", month: "short" });
  const labelEnd = formatDate(days[days.length - 1].date, { day: "numeric", month: "short" });
  const todayPoint = dayCount === 1 ? coords[0] : null;
  const todayPointClass = todayPoint && upperLimit !== null && todayPoint.day.kcal > upperLimit
    ? "over"
    : todayPoint && lowerLimit !== null && todayPoint.day.kcal > lowerLimit
      ? "warning"
      : "";

  host.innerHTML = `
    <svg class="nutrition-trend-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Calories consommées par jour${lowerLimit === null ? '' : `, objectif ${Math.round(lowerLimit)} kilocalories et limite sans déficit ${Math.round(upperLimit)} kilocalories`} ">
      <defs>
        <clipPath id="nutritionTrendGreenClip"><rect x="${left}" y="${lowerY === null ? top : lowerY}" width="${width-left-right}" height="${lowerY === null ? 0 : Math.max(0, top+plotHeight-lowerY)}" /></clipPath>
        <clipPath id="nutritionTrendOrangeClip"><rect x="${left}" y="${upperY === null ? top : upperY}" width="${width-left-right}" height="${lowerY === null || upperY === null ? 0 : Math.max(0, lowerY-upperY)}" /></clipPath>
        <clipPath id="nutritionTrendRedClip"><rect x="${left}" y="${top}" width="${width-left-right}" height="${upperY === null ? 0 : Math.max(0, upperY-top)}" /></clipPath>
      </defs>
      <line class="nutrition-trend-grid" x1="${left}" y1="${top+plotHeight}" x2="${width-right}" y2="${top+plotHeight}" />
      <path class="nutrition-trend-area${dayCount === 1 && todayPointClass ? ` ${todayPointClass}` : ""}" d="${area}" />
      ${lowerLimit === null
        ? `<path class="nutrition-trend-line" d="${line}" />`
        : `<path class="nutrition-trend-line" d="${line}" clip-path="url(#nutritionTrendGreenClip)" /><path class="nutrition-trend-line-orange" d="${line}" clip-path="url(#nutritionTrendOrangeClip)" /><path class="nutrition-trend-line-over" d="${line}" clip-path="url(#nutritionTrendRedClip)" /><line class="nutrition-trend-limit" x1="${left}" y1="${lowerY.toFixed(1)}" x2="${width-right}" y2="${lowerY.toFixed(1)}" /><line class="nutrition-trend-limit-upper" x1="${left}" y1="${upperY.toFixed(1)}" x2="${width-right}" y2="${upperY.toFixed(1)}" /><text class="nutrition-trend-limit-label" x="${width-right}" y="${Math.max(8, lowerY-3).toFixed(1)}" text-anchor="end">Objectif ${number(lowerLimit, 0)}</text><text class="nutrition-trend-limit-label" x="${width-right}" y="${Math.max(8, upperY-3).toFixed(1)}" text-anchor="end">Sans déficit ${number(upperLimit, 0)}</text>`}
      ${todayPoint ? `<circle class="nutrition-trend-point ${todayPointClass}" cx="${todayPoint.x.toFixed(1)}" cy="${todayPoint.y.toFixed(1)}" r="4" /><text class="nutrition-trend-value" x="${todayPoint.x.toFixed(1)}" y="${Math.max(10, todayPoint.y-9).toFixed(1)}" text-anchor="middle">${number(todayPoint.day.kcal, 0)} kcal</text>` : ""}
      <text class="nutrition-trend-axis" x="${left}" y="${height-3}">${escapeHTML(labelStart)}</text>
      <text class="nutrition-trend-axis" text-anchor="end" x="${width-right}" y="${height-3}">${escapeHTML(labelEnd)}</text>
    </svg>`;
}

/* =====================================================
   BUDGET CALORIQUE ET DÉPENSE GARMIN
===================================================== */

function localDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function calculateAge(birthDate) {
  const birth = new Date(`${birthDate}T12:00:00`);
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  if (now.getMonth() < birth.getMonth() ||
      (now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate())) age--;
  return age;
}

function getDailyBasalCalories() {
  const height = Number(currentProfile?.height_cm || 178);
  const birthDate = currentProfile?.birth_date || "1980-08-04";
  const age = calculateAge(birthDate);
  const latestWeight = withingsRows.find(row => Number(row.weight_kg) > 0)?.weight_kg;
  const weight = Number(latestWeight || currentProfile?.weight_kg || 80);
  // Mifflin-St Jeor homme, puis facteur 1,2 pour l'activité quotidienne hors sport.
  const bmr = 10 * weight + 6.25 * height - 5 * age + 5;
  return bmr * 1.2;
}

async function loadGarminDailyEnergy() {
  if (!client || !currentUser) return false;

  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);

  // Les calories sportives viennent des séances Garmin enregistrées, pas de la
  // dépense active quotidienne (qui inclut aussi les mouvements ordinaires).
  const { data, error } = await client
    .from("activities")
    .select("calories_kcal,started_at,source")
    .eq("user_id", currentUser.id)
    .eq("source", "garmin")
    .gte("started_at", start.toISOString())
    .lt("started_at", end.toISOString());

  if (error) {
    console.warn("Activités Garmin non accessibles :", error.message);
    garminActivityCalories = 0;
    garminActivityDataAvailable = false;
    dailyCalorieBudget = null;
    renderCalorieBudget();
    return false;
  }

  const sessions = data || [];
  garminActivityCalories = sessions.reduce((sum, activity) => {
    const kcal = Number(activity.calories_kcal);
    return sum + (Number.isFinite(kcal) && kcal > 0 ? kcal : 0);
  }, 0);
  garminActivityDataAvailable = true;

  const baseline = getDailyBasalCalories();
  dailyCalorieBudget = Math.max(0, Math.round(baseline + garminActivityCalories - DAILY_DEFICIT_TARGET));
  renderCalorieBudget();
  return true;
}

function renderCalorieBudget(consumedOverride) {
  const consumed = consumedOverride ?? todayFoods.reduce(
    (sum, item) => sum + Number(item.kcal || 0), 0
  );
  const budgetAvailable = Number.isFinite(dailyCalorieBudget) && dailyCalorieBudget > 0;
  const remaining = budgetAvailable ? dailyCalorieBudget - consumed : null;
  const consumedPercent = budgetAvailable ? consumed / dailyCalorieBudget * 100 : 0;

  setText("dailyCalorieBudget", budgetAvailable
    ? `${number(dailyCalorieBudget, 0)} kcal`
    : "En attente Garmin");
  setText("dailyCaloriesConsumed", `${number(consumed, 0)} kcal`);
  setText("dailyCaloriesRemaining", !budgetAvailable
    ? "En attente Garmin"
    : remaining >= 0
      ? `${number(remaining, 0)} kcal`
      : `${number(Math.abs(remaining), 0)} kcal au-dessus du budget`);

  const bar = $("calorieBudgetProgress");
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, consumedPercent))}%`;
  const progressText = $("calorieBudgetProgressText");
  if (progressText) progressText.textContent = budgetAvailable
    ? `${number(consumedPercent, 0)} % du budget consommé`
    : "En attente des données Garmin";

  setText("targetCaloriesValue", budgetAvailable
    ? `${number(dailyCalorieBudget, 0)} kcal`
    : "En attente Garmin");
}

/* =====================================================
   RÉCUPÉRATION GARMIN
===================================================== */

async function loadRecoveryMetrics() {
  if (!client || !currentUser) return false;

  const { data, error } = await client
    .from("daily_metrics")
    .select("metric_date,sleep_minutes,resting_hr_bpm,stress_score,body_battery")
    .eq("user_id", currentUser.id)
    .eq("source", "garmin")
    .order("metric_date", { ascending: false })
    .limit(7);

  if (error) {
    console.warn("Données de récupération Garmin non accessibles :", error.message);
    setText("recoveryStatus", "Données indisponibles");
    setText("recoveryGuidance", "Impossible de lire les données Garmin. Réessaie après vérification de la synchronisation.");
    return false;
  }

  const rows = data || [];
  const latest = rows.find(row => [row.sleep_minutes, row.resting_hr_bpm, row.stress_score, row.body_battery]
    .some(value => value !== null && value !== undefined && value !== ""));

  if (!latest) {
    setText("recoveryStatus", "En attente des données");
    setText("recoverySleep", "—");
    setText("recoveryRestingHr", "—");
    setText("recoveryStress", "—");
    setText("recoveryBodyBattery", "—");
    setText("recoveryDate", "Aucune donnée de récupération Garmin disponible pour les 7 derniers jours.");
    setText("recoveryGuidance", "Lance une synchronisation Garmin. Si les données restent absentes, elles ne sont peut-être pas fournies par ton appareil ou ton compte.");
    return true;
  }

  const hasAny = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
  setText("recoverySleep", hasAny(latest.sleep_minutes)
    ? `${Math.floor(Number(latest.sleep_minutes) / 60)} h ${String(Math.round(Number(latest.sleep_minutes) % 60)).padStart(2, "0")}` : "Non disponible");
  setText("recoveryRestingHr", hasAny(latest.resting_hr_bpm) ? `${number(latest.resting_hr_bpm, 0)} bpm` : "Non disponible");
  setText("recoveryStress", hasAny(latest.stress_score) ? `${number(latest.stress_score, 0)} / 100` : "Non disponible");
  setText("recoveryBodyBattery", hasAny(latest.body_battery) ? `${number(latest.body_battery, 0)} / 100` : "Non disponible");
  setText("recoveryStatus", "Données Garmin reçues");
  setText("recoveryDate", `Dernières données : ${formatDate(`${latest.metric_date}T12:00:00`, { day: "numeric", month: "short", year: "numeric" })}`);

  const sleepLow = hasAny(latest.sleep_minutes) && Number(latest.sleep_minutes) < 360;
  const batteryLow = hasAny(latest.body_battery) && Number(latest.body_battery) < 30;
  const batteryHigh = hasAny(latest.body_battery) && Number(latest.body_battery) >= 70;
  let guidance = "Consulte ces indicateurs avec tes sensations et ta fatigue. Aucun indicateur isolé ne décide de l'intensité de ta séance.";
  if (sleepLow || batteryLow) {
    guidance = "Quelques signaux invitent à la prudence. Si tu te sens également fatigué, réduis l'intensité ou privilégie une séance légère.";
  } else if (batteryHigh && hasAny(latest.sleep_minutes) && !sleepLow) {
    guidance = "Les indicateurs disponibles sont plutôt favorables. Confirme avec tes sensations avant de maintenir une séance intense.";
  }
  setText("recoveryGuidance", guidance);
  return true;
}

/* =====================================================
   NUTRITION : AFFICHAGE ET HISTORIQUE
===================================================== */


/* =====================================================
   TOLERANCE DIGESTIVE : INDICATEUR DE BALLONNEMENT
   Repère indicatif basé sur les aliments connus pour leur
   teneur en FODMAP ou leur potentiel de fermentation.
   Ce n'est ni un diagnostic ni une mesure individuelle.
===================================================== */
function getBloatingRisk(name, quantityGrams = null, ingredientsText = "") {
  const normalize = value => String(value || "").toLocaleLowerCase("fr")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim();
  const value = normalize(name);
  const ingredients = normalize(ingredientsText);
  const grams = Number(quantityGrams);

  // Les ingrédients déclarés sont prioritaires sur une simple supposition
  // fondée sur le nom. Il s'agit d'un repère de fermentation/FODMAP, pas
  // d'une mesure clinique ni d'une prédiction individuelle.
  const triggers = [
    { key: "fructanes", terms: ["oligofructose", "fructooligosaccharide", "fos", "inuline", "fibre de chicoree", "racine de chicoree"] },
    { key: "polyols", terms: ["sorbitol", "mannitol", "xylitol", "maltitol", "isomalt"] },
    { key: "gos", terms: ["galactooligosaccharide", "gos"] },
    { key: "fructose", terms: ["sirop de fructose", "sirop glucose fructose", "miel", "concentre de jus de pomme", "concentre de jus de poire"] },
    { key: "lactose", terms: ["lactose", "lait", "lait ecreme", "lait entier", "lactoserum", "petit lait", "creme"] },
    { key: "wheat", terms: ["farine de ble", "farine de seigle", "ble", "seigle", "orge"] },
    { key: "onion_garlic", terms: ["oignon", "ail", "echalote", "poudre d oignon", "poudre d ail"] }
  ];
  const detected = triggers.filter(group => group.terms.some(term => ingredients.includes(term)));
  if (ingredients) {
    const hasLactase = ingredients.includes("lactase");
    const relevant = detected.filter(group => !(group.key === "lactose" && hasLactase));
    let level = "low";
    if (relevant.some(group => group.key === "polyols")) level = "high";
    else if (relevant.length >= 2) level = "high";
    else if (relevant.length === 1) level = "moderate";
    else if (detected.some(group => group.key === "lactose") && !hasLactase) level = "moderate";
    if (Number.isFinite(grams) && grams >= 250 && level === "moderate") level = "high";
    return level;
  }

  const groups = [
    { level: "high", terms: ["oignon", "ail", "echalote", "poireau", "pomme", "pommes", "poire", "poires", "mangue", "pasteque", "chou fleur", "champignon", "lait", "lait de vache", "fromage frais", "ricotta", "glace", "miel", "sirop agave", "haricot rouge", "haricots rouges", "pois chiche", "pois chiches", "lentille", "lentilles", "pain de ble", "pain blanc", "pate de ble", "pates de ble", "seigle", "sorbitol", "mannitol", "xylitol"] },
    { level: "moderate", terms: ["avocat", "brocoli", "chou", "choux", "asperge", "betterave", "chou de bruxelles", "noix de cajou", "pistache", "yaourt", "yogourt", "fromage blanc", "abricot", "cerise", "nectarine", "peche", "prune", "ble", "avoine", "pois", "skyr"] },
    { level: "low", terms: ["riz", "pomme de terre", "pommes de terre", "carotte", "courgette", "concombre", "tomate", "salade", "epinard", "aubergine", "poivron", "orange", "mandarine", "kiwi", "fraise", "myrtille", "ananas", "raisin", "banane", "oeuf", "oeufs", "poulet", "dinde", "boeuf", "porc", "poisson", "saumon", "thon", "huile d olive", "huile de colza", "quinoa", "mais", "tofu ferme", "lait sans lactose", "fromage a pate dure"] }
  ];
  for (const group of groups) {
    if (group.terms.some(term => value === term || value.includes(term))) {
      let level = group.level;
      if (Number.isFinite(grams) && grams > 0) {
        if (level === "moderate" && grams >= 250) level = "high";
        if (level === "low" && grams >= 300 && ["banane", "mais", "quinoa"].some(term => value.includes(term))) level = "moderate";
      }
      return level;
    }
  }
  return "unknown";
}

function bloatingRiskMarkup(name, quantityGrams = null, ingredientsText = "") {
  const risk = getBloatingRisk(name, quantityGrams, ingredientsText);
  const labels = {
    low: ["Faible", "success"],
    moderate: ["Modéré", "warning"],
    high: ["Élevé", "danger"],
    unknown: ["Non évalué", "neutral"]
  };
  const [label, tone] = labels[risk];
  const score = { low: 18, moderate: 52, high: 88, unknown: 0 }[risk];
  return `<span class="bloating-risk ${tone}" title="Risque indicatif de ballonnement : ${label}">
    <span class="bloating-risk-label">Ballonnement : ${label}</span>
    <span class="bloating-risk-track ${risk === "unknown" ? "unrated" : ""}"><span style="width:${score}%"></span></span>
  </span>`;
}

function renderNutrition() {
  const calories = todayFoods.reduce(
    (sum, item) => sum + Number(item.kcal || 0),
    0
  );

  const protein = todayFoods.reduce(
    (sum, item) => sum + Number(item.protein_g || 0),
    0
  );

  const carbs = todayFoods.reduce(
    (sum, item) => sum + Number(item.carbs_g || 0),
    0
  );

  const fat = todayFoods.reduce(
    (sum, item) => sum + Number(item.fat_g || 0),
    0
  );

  setText("caloriesValue", number(calories, 0));
  setText("proteinValue", `${number(protein)} g`);
  setText("targetCaloriesValue", dailyCalorieBudget === null ? "En attente Garmin" : `${number(dailyCalorieBudget, 0)} kcal`);
  renderCalorieBudget(calories);

  setText(
    "nutritionStatus",
    `${number(carbs)} g glucides · ${number(fat)} g lipides`
  );

  const count = todayFoods.length;

  setText(
    "foodCount",
    `${count} entrée${count > 1 ? "s" : ""}`
  );

  const history = $("foodHistory");
  if (!history) return;

  if (count === 0) {
    history.innerHTML =
      '<p class="muted">Aucune consommation enregistrée aujourd’hui.</p>';
    return;
  }

  history.innerHTML = todayFoods.map(item => {
    const name = escapeHTML(
      item.product_name_snapshot || "Aliment"
    );

    const unit = item.quantity_unit || "g";
    const quantity = number(item.quantity_value ?? item.quantity_g, 1);
    const unitLabel = unit === "piece" ? "pièce(s)" : unit;
    const kcal = number(item.kcal, 0);
    const proteinValue = number(item.protein_g);

    const time = formatDate(item.consumed_at, {
      hour: "2-digit",
      minute: "2-digit"
    });

    return `
      <div class="food-history-item">
        <div class="food-history-info">
          <strong>${name}</strong>
          ${bloatingRiskMarkup(item.product_name_snapshot, item.quantity_g ?? item.quantity_value, item.ingredients_text)}
          <p class="muted">${time} · ${quantity} ${unitLabel}</p>
          <small>${kcal} kcal · ${proteinValue} g protéines</small>
        </div>
        <div class="food-history-actions">
          <button class="quiet compact" type="button" data-save-log-food="${escapeHTML(item.id)}" aria-label="Ajouter ${name} à la bibliothèque" title="Ajouter à la bibliothèque">＋</button>
          <button class="quiet compact" type="button" data-edit-food="${escapeHTML(item.id)}">Modifier</button>
          <button class="quiet" type="button" data-delete-food="${escapeHTML(item.id)}">Supprimer</button>
        </div>
      </div>
    `;
  }).join("");

  history.querySelectorAll("[data-delete-food]").forEach(button => {
    button.addEventListener("click", () => deleteFood(button.dataset.deleteFood));
  });
  history.querySelectorAll("[data-edit-food]").forEach(button => {
    button.addEventListener("click", () => editFoodQuantity(button.dataset.editFood));
  });
  history.querySelectorAll("[data-save-log-food]").forEach(button => {
    button.addEventListener("click", () => saveLoggedFoodToLibrary(button.dataset.saveLogFood, button));
  });
}

/* =====================================================
   NUTRITION : SAISIE MANUELLE
===================================================== */

/* =====================================================
   UNITÉS : LIBELLÉS ET BASE NUTRITIONNELLE
===================================================== */

function nutritionBasisForQuantityUnit(unit) {
  return unit === "ml" ? "ml" : "g";
}

function updateUnitLabels(prefix, unit) {
  const basis = nutritionBasisForQuantityUnit(unit);
  const basisLabel = basis === "ml" ? "100 ml" : "100 g";
  const basisSelect = $(prefix + "NutritionBasis");
  if (basisSelect) {
    basisSelect.value = basis;
    basisSelect.disabled = true;
  }
  const labels = prefix === "food"
    ? [["foodKcalLabel", `Calories pour ${basisLabel} (kcal)`], ["foodProteinLabel", `Protéines pour ${basisLabel}`], ["foodCarbsLabel", `Glucides pour ${basisLabel}`], ["foodFatLabel", `Lipides pour ${basisLabel}`]]
    : [["scanKcalLabel", `Calories pour ${basisLabel}`], ["scanProteinLabel", `Protéines pour ${basisLabel}`], ["scanCarbsLabel", `Glucides pour ${basisLabel}`], ["scanFatLabel", `Lipides pour ${basisLabel}`]];
  labels.forEach(([id, text]) => setText(id, text));
}

function updateFoodUnitLabels() {
  const unit = $("foodQuantityUnit")?.value || "g";
  updateUnitLabels("food", unit);
  const pieceField = $("foodPieceWeight");
  $("foodPieceWeightLabel")?.classList.toggle("hidden", unit !== "piece");
  pieceField?.classList.toggle("hidden", unit !== "piece");
}

function updateScanUnitLabels() {
  const unit = $("scanQuantityUnit")?.value || "g";
  updateUnitLabels("scan", unit);
  const pieceField = $("scanPieceWeight");
  $("scanPieceWeightLabel")?.classList.toggle("hidden", unit !== "piece");
  pieceField?.classList.toggle("hidden", unit !== "piece");
}

async function saveFood(event) {
  event.preventDefault();

  const button = $("foodForm").querySelector(
    'button[type="submit"]'
  );

  button.disabled = true;

  showMessage("foodMessage", "Enregistrement…");

  const quantity = Number($("foodQuantity").value);

  if (!Number.isFinite(quantity) || quantity <= 0) {
    showMessage(
      "foodMessage",
      "Indique une quantité valide.",
      true
    );

    button.disabled = false;
    return;
  }

  const unit = $("foodQuantityUnit").value;
  const basis = $("foodNutritionBasis").value;
  const pieceWeight = Number($("foodPieceWeight").value || 0);
  const requiredNutrition = ["foodKcal", "foodProtein"];
  if (requiredNutrition.some(id => $(id).value.trim() === "" || !Number.isFinite(Number($(id).value)) || Number($(id).value) < 0)) {
    showMessage("foodMessage", "Renseigne au minimum les calories et les protéines avec des valeurs valides.", true);
    button.disabled = false;
    return;
  }
  const optionalNutrition = ["foodCarbs", "foodFat"];
  if (optionalNutrition.some(id => $(id).value.trim() !== "" && (!Number.isFinite(Number($(id).value)) || Number($(id).value) < 0))) {
    showMessage("foodMessage", "Les glucides et lipides doivent être des valeurs positives ou nulles.", true);
    button.disabled = false;
    return;
  }
  if (unit === "piece" && pieceWeight <= 0) { showMessage("foodMessage", "Indique le poids d’une pièce pour calculer les valeurs nutritionnelles.", true); button.disabled = false; return; }
  if (unit === "ml" && basis !== "ml") { showMessage("foodMessage", "Pour un liquide, renseigne les valeurs pour 100 ml.", true); button.disabled = false; return; }
  if (unit !== "ml" && basis !== "g") { showMessage("foodMessage", "Pour cet aliment, renseigne les valeurs pour 100 g.", true); button.disabled = false; return; }
  const nutritionQuantity = unit === "piece" ? quantity * pieceWeight : quantity;
  const factor = nutritionQuantity / 100;
  const row = {
    user_id: currentUser.id,
    product_name_snapshot: $("foodName").value.trim(),
    quantity_g: unit === "ml" ? null : nutritionQuantity,
    quantity_value: quantity,
    quantity_unit: unit,
    nutrition_basis_unit: basis,
    kcal: Number($("foodKcal").value) * factor,
    protein_g: Number($("foodProtein").value) * factor,
    carbs_g: Number($("foodCarbs").value || 0) * factor,
    fat_g: Number($("foodFat").value || 0) * factor
  };

  try {
    const { error } = await client
      .from("nutrition_logs")
      .insert(row);

    if (error) throw error;

    $("foodForm").reset();

    const refreshed = await loadNutrition();

    showMessage(
      "foodMessage",
      refreshed
        ? "Consommation enregistrée."
        : "Consommation enregistrée, mais actualisation impossible."
    );

  } catch (error) {
    console.error("Erreur saisie manuelle :", error);

    showMessage(
      "foodMessage",
      `Erreur : ${error.message}`,
      true
    );

  } finally {
    button.disabled = false;
  }
}

/* =====================================================
   HISTORIQUE : MODIFICATION DE QUANTITÉ ET BIBLIOTHÈQUE
===================================================== */

async function editFoodQuantity(id) {
  const item = todayFoods.find(row => String(row.id) === String(id));
  if (!item) return;
  const unit = item.quantity_unit || "g";
  const oldQuantity = Number(item.quantity_value ?? item.quantity_g ?? 0);
  const unitLabel = unit === "piece" ? "pièce(s)" : unit;
  const answer = prompt(`Nouvelle quantité (${unitLabel}) pour « ${item.product_name_snapshot || "Aliment"} » :`, String(oldQuantity));
  if (answer === null) return;
  const newQuantity = Number(String(answer).replace(",", ".").trim());
  if (!Number.isFinite(newQuantity) || newQuantity <= 0) {
    alert("Indique une quantité numérique supérieure à zéro.");
    return;
  }
  if (!oldQuantity || oldQuantity <= 0) {
    alert("Impossible de recalculer cette entrée : ancienne quantité indisponible.");
    return;
  }
  const factor = newQuantity / oldQuantity;
  const oldNormalized = Number(item.quantity_g);
  const newNormalized = unit === "ml" ? null : (Number.isFinite(oldNormalized) && oldNormalized > 0 ? oldNormalized * factor : newQuantity * factor);
  const update = {
    quantity_value: newQuantity,
    quantity_g: newNormalized,
    kcal: Number(item.kcal || 0) * factor,
    protein_g: Number(item.protein_g || 0) * factor,
    carbs_g: Number(item.carbs_g || 0) * factor,
    fat_g: Number(item.fat_g || 0) * factor
  };
  const { error } = await client.from("nutrition_logs").update(update).eq("id", id).eq("user_id", currentUser.id);
  if (error) {
    alert(`Impossible de modifier la quantité : ${error.message}`);
    return;
  }
  await loadNutrition();
}

async function saveLoggedFoodToLibrary(id, button) {
  const item = todayFoods.find(row => String(row.id) === String(id));
  if (!item || !client || !currentUser) return;
  const name = String(item.product_name_snapshot || "").trim();
  if (!name) {
    alert("Cet aliment n'a pas de nom et ne peut pas être enregistré.");
    return;
  }
  if (button) button.disabled = true;
  try {
    const { data: existing, error: lookupError } = await client
      .from("food_products").select("id,name").eq("user_id", currentUser.id).ilike("name", name).limit(1);
    if (lookupError) throw lookupError;
    if (existing?.length) {
      if (button) button.textContent = "✓";
      showMessage("foodMessage", "Cet aliment est déjà dans ta bibliothèque.");
      return;
    }
    const unit = item.quantity_unit || "g";
    const quantityValue = Number(item.quantity_value ?? item.quantity_g ?? 0);
    const normalizedQuantity = unit === "ml" ? quantityValue : Number(item.quantity_g || quantityValue);
    if (!quantityValue || quantityValue <= 0 || !normalizedQuantity || normalizedQuantity <= 0) {
      throw new Error("Quantité insuffisante pour reconstituer les valeurs nutritionnelles.");
    }
    const factor = normalizedQuantity / 100;
    const row = {
      user_id: currentUser.id,
      name,
      brand: null,
      barcode: null,
      serving_basis_g: 100,
      serving_basis_value: unit === "piece" ? quantityValue : (unit === "ml" ? 100 : 100),
      serving_basis_unit: unit,
      nutrition_basis_unit: unit === "ml" ? "ml" : "g",
      piece_weight_g: unit === "piece" ? normalizedQuantity / quantityValue : null,
      kcal: Number(item.kcal || 0) / factor,
      protein_g: Number(item.protein_g || 0) / factor,
      carbs_g: Number(item.carbs_g || 0) / factor,
      fat_g: Number(item.fat_g || 0) / factor,
      sugars_g: 0,
      fiber_g: 0,
      source: "journal",
      ingredients_text: item.ingredients_text || null
    };
    const { error: insertError } = await client.from("food_products").insert(row);
    if (insertError) throw insertError;
    if (button) button.textContent = "✓";
    showMessage("foodMessage", "Aliment ajouté à ta bibliothèque, sans créer de nouvelle consommation.");
    await loadFoodLibrary();
  } catch (error) {
    console.error("Enregistrement depuis l'historique", error);
    alert(`Impossible d'ajouter cet aliment : ${error.message}`);
  } finally {
    if (button && button.isConnected && button.textContent !== "✓") button.disabled = false;
  }
}

/* =====================================================
   ANALYSE PHOTO D'UN REPAS
===================================================== */

async function fileToMealDataUrl(file) {
  if (!file || !file.type.startsWith("image/")) {
    throw new Error("Sélectionne une image valide.");
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("Impossible de lire cette image sur cet appareil."));
    });

    const maxDimension = 1600;
    const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Préparation de la photo impossible.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    let quality = 0.82;
    let dataUrl = canvas.toDataURL("image/jpeg", quality);
    while (dataUrl.length * 0.75 > 7.5 * 1024 * 1024 && quality > 0.5) {
      quality -= 0.08;
      dataUrl = canvas.toDataURL("image/jpeg", quality);
    }
    if (dataUrl.length * 0.75 > 7.5 * 1024 * 1024) {
      throw new Error("La photo reste trop volumineuse après compression. Choisis une image plus petite.");
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function handleMealPhotoSelection(event) {
  const file = event.target.files?.[0];
  if (!file) return;

  // Chaque nouvelle sélection invalide toute analyse ou préparation précédente.
  const revision = ++mealPhotoRevision;
  mealPhotoDataUrl = null;
  $("analyzeMealPhoto").disabled = true;
  $("mealPhotoPreview")?.removeAttribute("src");
  $("mealPhotoPreviewWrap")?.classList.add("hidden");
  $("mealAnalysisResults")?.classList.add("hidden");
  mealAnalysisItems = [];
  showMessage("mealPhotoMessage", "Préparation de la photo…");

  try {
    const preparedDataUrl = await fileToMealDataUrl(file);
    if (revision !== mealPhotoRevision) return;

    mealPhotoDataUrl = preparedDataUrl;
    $("mealPhotoPreview").src = preparedDataUrl;
    $("mealPhotoPreviewWrap")?.classList.remove("hidden");
    $("analyzeMealPhoto").disabled = false;
    showMessage("mealPhotoMessage", "Photo prête. Tu peux lancer l'analyse.");
  } catch (error) {
    if (revision !== mealPhotoRevision) return;
    clearMealPhoto();
    showMessage("mealPhotoMessage", error.message || "Impossible de préparer la photo.", true);
  }
}

function clearMealPhoto() {
  // Invalide aussi une réponse réseau qui arriverait après l'annulation.
  mealPhotoRevision++;
  mealPhotoDataUrl = null;
  if ($("mealPhotoInput")) $("mealPhotoInput").value = "";
  if ($("mealPhotoPreview")) $("mealPhotoPreview").removeAttribute("src");
  $("mealPhotoPreviewWrap")?.classList.add("hidden");
  $("analyzeMealPhoto").disabled = true;
  $("mealAnalysisResults")?.classList.add("hidden");
  mealAnalysisItems = [];
}

async function analyzeMealPhoto() {
  if (!client || !currentUser) {
    showMessage("mealPhotoMessage", "Connecte-toi pour analyser un repas.", true);
    return;
  }
  if (!mealPhotoDataUrl || mealAnalysisBusy) return;

  mealAnalysisBusy = true;
  const requestRevision = mealPhotoRevision;
  const requestImage = mealPhotoDataUrl;
  const button = $("analyzeMealPhoto");
  button.disabled = true;
  showMessage("mealPhotoMessage", "Analyse en cours… Cela peut prendre quelques secondes.");

  try {
    const { data, error } = await client.functions.invoke("analyze-meal-photo", {
      body: { image: requestImage }
    });
    // Une nouvelle photo ou une annulation rend cette réponse obsolète.
    if (requestRevision !== mealPhotoRevision) return;
    if (error) {
      let detail = error.message || "Erreur lors de l'appel de la fonction.";
      try {
        const response = error.context;
        if (response && typeof response.json === "function") {
          const payload = await response.json();
          if (payload?.error) detail = payload.error;
        }
      } catch (_) {}
      throw new Error(detail);
    }
    if (!data?.success || !Array.isArray(data.items)) {
      throw new Error(data?.error || "La réponse d'analyse est incomplète.");
    }

    mealAnalysisItems = data.items.map((item, index) => {
      const grams = Number(item.estimated_grams);
      const name = String(item.name || "").trim();
      const nutrition = ["kcal", "protein_g", "carbs_g", "fat_g"]
        .map(key => Number(item[key]));

      if (!name || !Number.isFinite(grams) || grams <= 0 || grams > 5000 ||
          nutrition.some(value => !Number.isFinite(value) || value < 0)) {
        throw new Error("L'analyse a retourné un aliment ou une quantité nutritionnelle invalide. Relance l'analyse ou ajoute cet aliment manuellement.");
      }

      const factor = grams / 100;
      const normalizeName = value => String(value || "").trim().toLocaleLowerCase("fr")
        .normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
      const libraryMatch = libraryProducts.find(product =>
        normalizeName(product.name) === normalizeName(name) &&
        String(product.nutrition_basis_unit || "g") === "g"
      );

      return {
        id: `meal-${Date.now()}-${index}`,
        name,
        preparation: String(item.preparation || ""),
        grams,
        kcal100: libraryMatch ? Number(libraryMatch.kcal) || 0 : nutrition[0] / factor,
        protein100: libraryMatch ? Number(libraryMatch.protein_g) || 0 : nutrition[1] / factor,
        carbs100: libraryMatch ? Number(libraryMatch.carbs_g) || 0 : nutrition[2] / factor,
        fat100: libraryMatch ? Number(libraryMatch.fat_g) || 0 : nutrition[3] / factor,
        nutritionSource: libraryMatch ? `bibliothèque personnelle · ${libraryMatch.name}` : "estimation IA",
        confidence: String(item.confidence || "medium"),
        assumptions: String(item.assumptions || "")
      };
    });

    setText("mealAnalysisDescription", data.meal_description || "Repas analysé");
    setText("mealAnalysisConfidence", `Confiance : ${data.analysis_confidence || "medium"}`);
    setText("mealAnalysisWarnings", Array.isArray(data.warnings) ? data.warnings.join(" · ") : "");
    renderMealAnalysisItems();
    $("mealAnalysisResults")?.classList.remove("hidden");
    showMessage("mealPhotoMessage", mealAnalysisItems.length
      ? "Analyse terminée. Vérifie les aliments et les quantités avant validation."
      : "Aucun aliment n'a pu être identifié de façon fiable. Tu peux ajouter les aliments manuellement.");
  } catch (error) {
    console.error("Analyse photo du repas :", error);
    showMessage("mealPhotoMessage", `Analyse impossible : ${error.message}`, true);
  } finally {
    mealAnalysisBusy = false;
    button.disabled = !mealPhotoDataUrl;
  }
}

function renderMealAnalysisItems() {
  const host = $("mealAnalysisItems");
  if (!host) return;
  host.innerHTML = mealAnalysisItems.map(item => {
    const macros = mealItemMacros(item);
    return `<div class="meal-ingredient" data-meal-id="${escapeHTML(item.id)}">
      <div class="meal-ingredient-top"><label>Aliment<input class="meal-item-name" type="text" maxlength="120" value="${escapeHTML(item.name)}"></label><button class="quiet meal-item-remove" type="button" data-remove-meal-item="${escapeHTML(item.id)}" aria-label="Retirer cet aliment">×</button></div>
      ${bloatingRiskMarkup(item.name, item.grams, item.ingredients_text)}
      ${item.preparation ? `<p class="meal-item-assumption">Préparation : ${escapeHTML(item.preparation)}</p>` : ""}
      <p class="meal-item-source">Valeurs : ${escapeHTML(item.nutritionSource || "estimation IA")}</p>
      <label>Quantité estimée (g)<input class="meal-item-grams" type="number" min="0.1" max="5000" step="1" value="${number(item.grams, 1).replace(/\s/g, "").replace(",", ".")}"></label>
      <div class="meal-item-macros"><span>${Math.round(macros.kcal)} kcal</span><span>P ${number(macros.protein, 1)} g</span><span>G ${number(macros.carbs, 1)} g</span><span>L ${number(macros.fat, 1)} g</span></div>
      <details class="meal-item-details"><summary>Corriger les valeurs nutritionnelles / 100 g</summary><div class="meal-item-edit-grid">
        <label>kcal<input class="meal-item-kcal" type="number" min="0" step="0.1" value="${Number(item.kcal100.toFixed(1))}"></label>
        <label>Protéines<input class="meal-item-protein" type="number" min="0" step="0.1" value="${Number(item.protein100.toFixed(1))}"></label>
        <label>Glucides<input class="meal-item-carbs" type="number" min="0" step="0.1" value="${Number(item.carbs100.toFixed(1))}"></label>
        <label>Lipides<input class="meal-item-fat" type="number" min="0" step="0.1" value="${Number(item.fat100.toFixed(1))}"></label>
      </div></details>
      ${item.assumptions ? `<p class="meal-item-assumption">${escapeHTML(item.assumptions)}</p>` : ""}
    </div>`;
  }).join("");
  updateMealAnalysisTotals();
}

function mealItemMacros(item) {
  const factor = Math.max(0, Number(item.grams) || 0) / 100;
  return {
    kcal: Math.max(0, Number(item.kcal100) || 0) * factor,
    protein: Math.max(0, Number(item.protein100) || 0) * factor,
    carbs: Math.max(0, Number(item.carbs100) || 0) * factor,
    fat: Math.max(0, Number(item.fat100) || 0) * factor
  };
}

function updateMealAnalysisTotals() {
  const totals = mealAnalysisItems.reduce((sum, item) => {
    const macros = mealItemMacros(item);
    sum.kcal += macros.kcal;
    sum.protein += macros.protein;
    sum.carbs += macros.carbs;
    sum.fat += macros.fat;
    return sum;
  }, { kcal: 0, protein: 0, carbs: 0, fat: 0 });
  setText("mealTotalKcal", String(Math.round(totals.kcal)));
  setText("mealTotalProtein", `${number(totals.protein, 1)} g`);
  setText("mealTotalCarbs", `${number(totals.carbs, 1)} g`);
  setText("mealTotalFat", `${number(totals.fat, 1)} g`);
}

function handleMealIngredientInput(event) {
  const card = event.target.closest(".meal-ingredient");
  if (!card) return;
  const item = mealAnalysisItems.find(entry => entry.id === card.dataset.mealId);
  if (!item) return;
  const fieldMap = {
    ".meal-item-name": "name",
    ".meal-item-grams": "grams",
    ".meal-item-kcal": "kcal100",
    ".meal-item-protein": "protein100",
    ".meal-item-carbs": "carbs100",
    ".meal-item-fat": "fat100"
  };
  for (const [selector, key] of Object.entries(fieldMap)) {
    if (event.target.matches(selector)) {
      if (key === "name") item[key] = event.target.value;
      else {
        const value = Number(event.target.value);
        if (Number.isFinite(value) && value >= 0) item[key] = value;
      }
      break;
    }
  }
  const riskHost = card.querySelector(".bloating-risk");
  if (riskHost) riskHost.outerHTML = bloatingRiskMarkup(item.name, item.grams, item.ingredients_text);
  const macros = mealItemMacros(item);
  const macroHost = card.querySelector(".meal-item-macros");
  if (macroHost) macroHost.innerHTML = `<span>${Math.round(macros.kcal)} kcal</span><span>P ${number(macros.protein, 1)} g</span><span>G ${number(macros.carbs, 1)} g</span><span>L ${number(macros.fat, 1)} g</span>`;
  updateMealAnalysisTotals();
}

function handleMealIngredientAction(event) {
  const button = event.target.closest("[data-remove-meal-item]");
  if (!button) return;
  mealAnalysisItems = mealAnalysisItems.filter(item => item.id !== button.dataset.removeMealItem);
  renderMealAnalysisItems();
}

function addMealIngredient() {
  mealAnalysisItems.push({
    id: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: "Nouvel aliment",
    preparation: "",
    nutritionSource: "saisie manuelle",
    grams: 100,
    kcal100: 0,
    protein100: 0,
    carbs100: 0,
    fat100: 0,
    confidence: "low",
    assumptions: "Aliment ajouté manuellement : complète ses valeurs pour obtenir une estimation utile."
  });
  renderMealAnalysisItems();
  const last = $("mealAnalysisItems")?.lastElementChild;
  last?.querySelector(".meal-item-name")?.focus();
  last?.querySelector(".meal-item-details")?.setAttribute("open", "");
}

async function saveAnalyzedMeal() {
  if (!client || !currentUser || !mealAnalysisItems.length) {
    showMessage("mealPhotoMessage", "Aucun aliment à enregistrer.", true);
    return;
  }
  const button = $("saveAnalyzedMeal");
  if (button.disabled) return;
  const rows = [];
  for (const item of mealAnalysisItems) {
    const name = String(item.name || "").trim();
    const grams = Number(item.grams);
    if (!name || !Number.isFinite(grams) || grams <= 0 || grams > 5000) {
      showMessage("mealPhotoMessage", "Vérifie le nom et la quantité de chaque aliment (0 à 5 000 g).", true);
      return;
    }
    const rawNutrition = [item.kcal100, item.protein100, item.carbs100, item.fat100].map(Number);
    if (rawNutrition.some(value => !Number.isFinite(value) || value < 0) ||
        Number(item.kcal100) > 1000 ||
        [item.protein100, item.carbs100, item.fat100].some(value => Number(value) > 100)) {
      showMessage("mealPhotoMessage", `Vérifie les valeurs nutritionnelles de « ${name} » (pour 100 g).`, true);
      return;
    }
    const macros = mealItemMacros(item);
    rows.push({
      user_id: currentUser.id,
      product_name_snapshot: name,
      quantity_g: grams,
      quantity_value: grams,
      quantity_unit: "g",
      nutrition_basis_unit: "g",
      kcal: macros.kcal,
      protein_g: macros.protein,
      carbs_g: macros.carbs,
      fat_g: macros.fat
    });
  }

  button.disabled = true;
  showMessage("mealPhotoMessage", "Enregistrement du repas dans ton journal…");
  try {
    const { error } = await client.from("nutrition_logs").insert(rows);
    if (error) throw error;
    await loadNutrition();
    discardMealAnalysis();
    showMessage("mealPhotoMessage", `${rows.length} aliment(s) ajouté(s) au journal. Vérifie les quantités : l'analyse photo reste une estimation.`, false);
  } catch (error) {
    console.error("Enregistrement du repas analysé :", error);
    showMessage("mealPhotoMessage", `Enregistrement impossible : ${error.message}`, true);
  } finally {
    button.disabled = false;
  }
}

function discardMealAnalysis() {
  mealAnalysisItems = [];
  $("mealAnalysisResults")?.classList.add("hidden");
  clearMealPhoto();
  showMessage("mealPhotoMessage", "Analyse annulée. Aucun aliment n'a été enregistré.");
}

/* =====================================================
   NUTRITION : SUPPRESSION
===================================================== */

async function deleteFood(id) {
  if (!confirm("Supprimer cette entrée alimentaire ?")) return;

  const { error } = await client
    .from("nutrition_logs")
    .delete()
    .eq("id", id)
    .eq("user_id", currentUser.id);

  if (error) {
    alert(`Impossible de supprimer : ${error.message}`);
    return;
  }

  await loadNutrition();
}

/* =====================================================
   ENTRAÎNEMENTS
===================================================== */

async function loadWorkouts() {
  const { count, error } = await client
    .from("strength_workouts")
    .select("*", { count: "exact", head: true })
    .eq("user_id", currentUser.id)
    .gte("started_at", getStartOfWeek());

  if (error) {
    console.error("Erreur séances", error);
    setText("workoutsValue", "—");
    return false;
  }

  setText("workoutsValue", String(count || 0));
  return true;
}

/* =====================================================
   WITHINGS : CHARGEMENT
===================================================== */

async function loadWithings() {
  setText("compositionDate", "Chargement…");

  const { data, error } = await client
    .from("body_measurements")
    .select("id,measured_at,source,weight_kg,body_fat_pct,fat_mass_kg,muscle_mass_kg,lean_mass_kg,water_pct,bone_mass_kg,visceral_fat_index")
    .eq("user_id", currentUser.id)
    .eq("source", "withings")
    .order("measured_at", { ascending: false })
    .limit(1000);

  if (error) {
    console.error("Erreur Withings", error);

    setText("compositionDate", "Erreur");
    setText("weightDate", "Impossible de charger les données Withings");

    return false;
  }

  withingsRows = data || [];

  renderLatestWithings();
  renderCharts();
  if (garminActivityDataAvailable) {
    dailyCalorieBudget = Math.max(0, Math.round(getDailyBasalCalories() + garminActivityCalories - DAILY_DEFICIT_TARGET));
    renderCalorieBudget();
  }
  return true;
}

/* =====================================================
   WITHINGS : DERNIÈRE MESURE
===================================================== */

function renderLatestWithings() {
  const latest = withingsRows.find(row =>
    row.weight_kg !== null && row.weight_kg !== undefined
  );

  if (!latest) {
    setText("weightValue", "—");
    setText("weightDate", "Aucune pesée Withings synchronisée");
    setText("compWeight", "—");
    setText("compositionDate", "Aucune donnée");

    setText(
      "weightProgress",
      "Synchronise Withings pour afficher tes mesures."
    );

    return;
  }

  setText("weightValue", kg(latest.weight_kg));

  setText("weightDate", formatDate(latest.measured_at, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }));

  setText("compWeight", kg(latest.weight_kg));
  setText("compFatPct", pct(latest.body_fat_pct));

  setText(
    "compFatKg",
    latest.fat_mass_kg == null
      ? "—"
      : kg(latest.fat_mass_kg)
  );

  setText("compMuscle", kg(latest.muscle_mass_kg));
  setText("compLean", kg(latest.lean_mass_kg));
  setText("compBone", kg(latest.bone_mass_kg));

  setText(
    "compVisceral",
    latest.visceral_fat_index == null
      ? "—"
      : number(latest.visceral_fat_index, 0)
  );

  setText("compWater", pct(latest.water_pct));

  setText("compositionDate", formatDate(latest.measured_at, {
    day: "numeric",
    month: "short",
    year: "numeric"
  }));

  setText(
    "weightProgress",
    `Écart avec ton objectif : ${number(
      Number(latest.weight_kg) - TARGET_WEIGHT
    )} kg`
  );
}

/* =====================================================
   PESÉE MANUELLE
===================================================== */

async function saveManualWeight(event) {
  event.preventDefault();

  const value = Number($("weightInput").value);

  if (!Number.isFinite(value) || value < 30 || value > 300) {
    showMessage("weightMessage", "Entre un poids valide.", true);
    return;
  }

  const { error } = await client
    .from("body_measurements")
    .insert({
      user_id: currentUser.id,
      measured_at: new Date().toISOString(),
      source: "manual",
      external_id: `manual-${Date.now()}`,
      weight_kg: value
    });

  if (error) {
    showMessage(
      "weightMessage",
      `Erreur : ${error.message}`,
      true
    );

    return;
  }

  $("weightForm").reset();

  showMessage(
    "weightMessage",
    "Pesée manuelle enregistrée. Elle reste séparée de Withings."
  );
}

/* =====================================================
   GRAPHIQUES WITHINGS
===================================================== */

function renderCharts() {
  const cutoff = Date.now() - currentPeriod * 86400000;

  const rows = withingsRows
    .filter(row =>
      new Date(row.measured_at).getTime() >= cutoff
    )
    .sort((a, b) =>
      new Date(a.measured_at) - new Date(b.measured_at)
    );

  renderSingleChart(
    "weightChart",
    rows,
    "weight_kg",
    "kg",
    "weightChange"
  );

  renderSingleChart(
    "fatChart",
    rows,
    "body_fat_pct",
    "%",
    "fatChange"
  );

  renderSingleChart(
    "muscleChart",
    rows,
    "muscle_mass_kg",
    "kg",
    "muscleChange"
  );
}

function renderSingleChart(
  containerId,
  rows,
  key,
  unit,
  changeId
) {
  const host = $(containerId);
  if (!host) return;

  const points = rows.filter(row =>
    row[key] !== null &&
    row[key] !== undefined &&
    Number.isFinite(Number(row[key]))
  );

  if (!points.length) {
    host.innerHTML =
      '<p class="muted">Pas encore assez de mesures Withings sur cette période.</p>';

    setText(changeId, "—");
    return;
  }

  const values = points.map(row => Number(row[key]));

  const min = Math.min(...values);
  const max = Math.max(...values);

  const range = Math.max(
    max - min,
    unit === "%" ? 0.5 : 0.3
  );

  const pad = range * 0.18;

  const low = min - pad;
  const high = max + pad;

  const width = 600;
  const height = 150;

  const left = 44;
  const right = 12;
  const top = 12;
  const bottom = 26;

  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;

  const coords = points.map((row, index) => {
    const x = points.length === 1
      ? left + plotWidth / 2
      : left + index / (points.length - 1) * plotWidth;

    const y =
      top + (high - Number(row[key])) / (high - low) * plotHeight;

    return {
      x,
      y,
      row,
      value: Number(row[key])
    };
  });

  const path = coords.map((point, index) =>
    `${index === 0 ? "M" : "L"} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`
  ).join(" ");

  const circles = coords.map(point =>
    `<circle cx="${point.x}" cy="${point.y}" r="3.5">
      <title>${number(point.value)} ${unit} · ${formatDate(
        point.row.measured_at,
        {
          day: "numeric",
          month: "short"
        }
      )}</title>
    </circle>`
  ).join("");

  const difference = values[values.length - 1] - values[0];
  const sign = difference > 0 ? "+" : "";

  setText(
    changeId,
    `${sign}${number(difference)} ${unit}`
  );

  const startLabel = formatDate(points[0].measured_at, {
    day: "numeric",
    month: "short"
  });

  const endLabel = formatDate(
    points[points.length - 1].measured_at,
    {
      day: "numeric",
      month: "short"
    }
  );

  host.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" role="img">
      <line class="chart-gridline"
        x1="${left}" y1="${top + plotHeight / 2}"
        x2="${width - right}" y2="${top + plotHeight / 2}"></line>
      <line class="chart-gridline"
        x1="${left}" y1="${top + plotHeight}"
        x2="${width - right}" y2="${top + plotHeight}"></line>
      <text class="chart-axis" x="2" y="${top + 4}">${number(high)}</text>
      <text class="chart-axis" x="2" y="${top + plotHeight}">${number(low)}</text>
      <path class="chart-line" d="${path}"></path>
      ${circles}
      <text class="chart-axis" x="${left}" y="${height - 4}">${startLabel}</text>
      <text class="chart-axis" text-anchor="end"
        x="${width - right}" y="${height - 4}">${endLabel}</text>
    </svg>
    <div class="chart-latest">
      ${number(values[values.length - 1])} ${unit} ·
      ${points.length} mesure${points.length > 1 ? "s" : ""}
    </div>
  `;
}

/* =====================================================
   SCANNER EAN - ZXING - OPEN FOOD FACTS
===================================================== */

function isValidGtin(value) {
  if (!/^(?:\d{8}|\d{12,14})$/.test(value)) return false;
  const digits = value.split("").map(Number);
  const check = digits.pop();
  let sum = 0;
  let weight = 3;
  for (let i = digits.length - 1; i >= 0; i--) {
    sum += digits[i] * weight;
    weight = weight === 3 ? 1 : 3;
  }
  return (10 - (sum % 10)) % 10 === check;
}

function extractProductGtin(rawValue) {
  const value = String(rawValue || "").replace(/\u001d/g, "<GS>").trim();

  // GS1 DataMatrix : AI 01 suivi d'un GTIN-14. Accepte aussi le préfixe ]d2.
  const gs1Match = value.match(/(?:^|\D)01(\d{14})(?=$|\D)/);
  if (gs1Match) {
    const gtin14 = gs1Match[1];
    if (isValidGtin(gtin14)) {
      // Open Food Facts référence souvent le même produit en EAN-13.
      const compact = gtin14.replace(/^0+/, "");
      if ([8, 12, 13, 14].includes(compact.length) && isValidGtin(compact)) return compact;
      return gtin14;
    }
  }

  // Code linéaire EAN/UPC ou GTIN brut décodé depuis le DataMatrix.
  const digits = value.replace(/\D/g, "");
  if ([8, 12, 13, 14].includes(digits.length) && isValidGtin(digits)) return digits;

  // Certains lecteurs retournent le GTIN-14 avec des zéros de remplissage.
  if (digits.length > 14) {
    const candidates = [digits.slice(-14), digits.slice(-13), digits.slice(-12), digits.slice(-8)];
    return candidates.find(candidate => [8, 12, 13, 14].includes(candidate.length) && isValidGtin(candidate)) || null;
  }
  return null;
}

async function startScanner() {
  if (scannerControls || scannerBusy) return;

  const video = $("scannerVideo");
  const panel = $("scannerPanel");
  if (!video || !panel) return;

  if (!window.ZXing?.DataMatrixReader || !window.ZXing?.MultiFormatReader ||
      !window.ZXing?.RGBLuminanceSource || !window.ZXing?.BinaryBitmap ||
      !window.ZXing?.HybridBinarizer) {
    panel.classList.remove("hidden");
    showMessage("scannerMessage", "Le moteur de lecture n'a pas pu être chargé. Vérifie la connexion Internet.", true);
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    panel.classList.remove("hidden");
    showMessage("scannerMessage", "La caméra nécessite HTTPS et un navigateur compatible.", true);
    return;
  }

  scannerBusy = true;
  scanDetected = false;
  panel.classList.remove("hidden");
  $("scannedProduct")?.classList.add("hidden");
  showMessage("scannerMessage", "Ouverture de la caméra arrière…");

  try {
    // On demande d'abord une caméra arrière sans imposer une résolution trop élevée :
    // Safari choisit ainsi un mode réellement supporté par le capteur.
    scannerStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 24, max: 30 }
      }
    });

    video.srcObject = scannerStream;
    video.setAttribute("playsinline", "true");
    video.muted = true;
    await video.play();

    const track = scannerStream.getVideoTracks()[0];
    try {
      const caps = track?.getCapabilities?.();
      if (caps?.focusMode?.includes("continuous")) {
        await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] });
      }
    } catch (focusError) {
      console.debug("Autofocus continu non disponible", focusError);
    }

    scannerCanvas = document.createElement("canvas");
    scannerControls = { stop: () => { if (scannerFrameTimer) cancelAnimationFrame(scannerFrameTimer); scannerFrameTimer = null; } };
    scannerBusy = false;
    showMessage("scannerMessage", "Recherche EAN et DataMatrix… Maintiens le code net et entièrement visible.");
    scanFrameLoop(video);
  } catch (error) {
    console.error("Erreur caméra", error);
    scannerBusy = false;
    await stopScanner();
    panel.classList.remove("hidden");
    showMessage("scannerMessage", `Impossible d'ouvrir la caméra : ${error.message || "autorisation refusée"}.`, true);
  }
}

function makeZXingBitmap(canvas) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const source = new ZXing.RGBLuminanceSource(image.data, image.width, image.height);
  return new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(source));
}

function decodeCanvasWith(reader, canvas) {
  try {
    const bitmap = makeZXingBitmap(canvas);
    return reader.decode(bitmap);
  } catch (_) {
    return null;
  } finally {
    try { reader.reset?.(); } catch (_) {}
  }
}

function rotateVideoFrame(video, canvas, quarterTurns) {
  const sourceW = video.videoWidth;
  const sourceH = video.videoHeight;
  const swap = quarterTurns % 2 === 1;
  canvas.width = swap ? sourceH : sourceW;
  canvas.height = swap ? sourceW : sourceH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.save();
  if (quarterTurns === 1) {
    ctx.translate(canvas.width, 0); ctx.rotate(Math.PI / 2);
  } else if (quarterTurns === 2) {
    ctx.translate(canvas.width, canvas.height); ctx.rotate(Math.PI);
  } else if (quarterTurns === 3) {
    ctx.translate(0, canvas.height); ctx.rotate(-Math.PI / 2);
  }
  ctx.drawImage(video, 0, 0, sourceW, sourceH);
  ctx.restore();
}

async function handleScannerResult(result) {
  if (!result || scanDetected) return;
  scanDetected = true;
  const rawValue = String(result.getText?.() || "").trim();
  const barcode = extractProductGtin(rawValue);
  const format = result.getBarcodeFormat?.()?.toString?.() || "inconnu";
  await stopScanner();
  if (!barcode) {
    $("scannerPanel")?.classList.remove("hidden");
    showMessage("scannerMessage", `Code ${format} détecté, mais aucun GTIN exploitable. Données lues : ${rawValue.slice(0, 80)}`, true);
    return;
  }
  showMessage("scannerMessage", `Code ${format} lu : ${barcode}. Recherche du produit…`);
  await lookupOpenFoodFacts(barcode);
}

function scanFrameLoop(video) {
  if (scanDetected || !scannerStream || video.readyState < 2) {
    scannerFrameTimer = requestAnimationFrame(() => scanFrameLoop(video));
    return;
  }

  // Deux lecteurs distincts : DataMatrix dédié, puis EAN/UPC multiformat.
  // On essaie les quatre rotations car les emballages frais sont souvent filmés
  // avec le code dans une orientation différente de celle du téléphone.
  const dmReader = new ZXing.DataMatrixReader();
  const hints = new Map();
  if (ZXing.DecodeHintType && ZXing.BarcodeFormat) {
    hints.set(ZXing.DecodeHintType.TRY_HARDER, true);
    hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [
      ZXing.BarcodeFormat.EAN_13,
      ZXing.BarcodeFormat.EAN_8,
      ZXing.BarcodeFormat.UPC_A,
      ZXing.BarcodeFormat.UPC_E
    ].filter(Boolean));
  }
  const linearReader = new ZXing.MultiFormatReader();
  linearReader.setHints(hints);

  let found = null;
  const dmHints = new Map();
  if (ZXing.DecodeHintType) dmHints.set(ZXing.DecodeHintType.TRY_HARDER, true);
  dmReader.setHints?.(dmHints);
  for (let rotation = 0; rotation < 4 && !found; rotation++) {
    rotateVideoFrame(video, scannerCanvas, rotation);
    found = decodeCanvasWith(dmReader, scannerCanvas) || decodeCanvasWith(linearReader, scannerCanvas);
  }

  if (found) {
    handleScannerResult(found);
    return;
  }

  // Cadence modérée pour laisser Safari et l'autofocus stabiliser l'image.
  scannerFrameTimer = setTimeout(() => {
    scannerFrameTimer = requestAnimationFrame(() => scanFrameLoop(video));
  }, 140);
}

async function stopScanner() {
  scannerBusy = true;
  try {
    if (scannerControls) {
      scannerControls.stop();
      scannerControls = null;
    }
    if (scannerFrameTimer) {
      clearTimeout(scannerFrameTimer);
      cancelAnimationFrame(scannerFrameTimer);
      scannerFrameTimer = null;
    }
    try { scannerReader?.reset?.(); } catch (_) {}
    scannerReader = null;
    if (scannerStream) {
      scannerStream.getTracks().forEach(track => track.stop());
      scannerStream = null;
    }
    const video = $("scannerVideo");
    if (video?.srcObject) {
      video.srcObject.getTracks().forEach(track => track.stop());
      video.srcObject = null;
    }
  } catch (error) {
    console.warn("Arrêt caméra", error);
  }
  scannerBusy = false;
  $("scannerPanel")?.classList.add("hidden");
}

/* =====================================================
   OPEN FOOD FACTS : RECHERCHE DU PRODUIT
===================================================== */

async function lookupOpenFoodFacts(barcode) {
  showMessage("scanSaveMessage", "");
  $("scannedProduct")?.classList.add("hidden");
  showMessage("scannerMessage", "Recherche du produit…");

  if (!client || !currentUser) {
    showMessage("scannerMessage", "Ta session a expiré. Reconnecte-toi avant de scanner.", true);
    return;
  }

  try {
    const { data, error } = await client.functions.invoke("off-product-lookup", {
      body: { barcode: String(barcode).trim() }
    });
    if (error) {
      console.error("Fonction Open Food Facts :", error);
      throw new Error(`Service de recherche inaccessible (${error.message || "erreur de fonction"}).`);
    }
    if (!data?.ok) {
      const detail = data?.message || "Le service Open Food Facts n'a pas répondu correctement.";
      if (data?.reason === "invalid_barcode") {
        throw new Error(`${detail} Vise le code EAN imprimé sous le code carré.`);
      }
      const status = data?.upstreamStatus ? `HTTP ${data.upstreamStatus}` : "réseau indisponible";
      throw new Error(`${detail} (${status}).`);
    }
    if (!data.found || !data.product) {
      $("scannerPanel")?.classList.remove("hidden");
      showMessage("scannerMessage", `Produit ${barcode} introuvable dans Open Food Facts. Tu peux utiliser la saisie manuelle.`, true);
      return;
    }

    const product = data.product;
    const nutriments = product.nutriments || {};
    const kcal = nutriments["energy-kcal_100g"] ??
      (nutriments["energy-kj_100g"] != null ? Number(nutriments["energy-kj_100g"]) / 4.184 : null);

    scannedProductData = {
      barcode,
      name: product.product_name || product.product_name_fr || "Produit sans nom",
      brand: product.brands || "",
      kcal: kcal == null ? 0 : Number(kcal),
      protein: Number(nutriments.proteins_100g || 0),
      carbs: Number(nutriments.carbohydrates_100g || 0),
      fat: Number(nutriments.fat_100g || 0),
      sugars: Number(nutriments.sugars_100g || 0),
      fiber: Number(nutriments.fiber_100g || 0),
      ingredients_text: product.ingredients_text_fr || product.ingredients_text || "",
      allergens: product.allergens || ""
    };
    showScannedProduct();
  } catch (error) {
    console.error("Recherche Open Food Facts :", error);
    $("scannerPanel")?.classList.remove("hidden");
    showMessage("scannerMessage", `Erreur de recherche : ${error.message}`, true);
  }
}

/* =====================================================
   SCANNER : AFFICHAGE DU PRODUIT
===================================================== */

function showScannedProduct() {
  const product = scannedProductData;
  if (!product) return;

  setText("scannedProductName", product.name);
  const scanRiskHost = $("scanBloatingRisk");
  if (scanRiskHost) scanRiskHost.innerHTML = bloatingRiskMarkup(product.name, null, product.ingredients_text);

  setText(
    "scannedProductDetails",
    product.brand
      ? `Marque : ${product.brand}`
      : "Marque non renseignée"
  );

  $("scanCalories").value = product.kcal;
  $("scanProtein").value = product.protein;
  $("scanCarbs").value = product.carbs;
  $("scanFat").value = product.fat;

  $("scanQuantity").value = "";

  showMessage("scanSaveMessage", "");

  $("scannerPanel")?.classList.add("hidden");
  $("scannedProduct")?.classList.remove("hidden");

  updateScanPreview();

  $("scanQuantity")?.focus();
}

/* =====================================================
   SCANNER : CALCUL DES MACROS
===================================================== */

function updateScanPreview() {
  const quantity = Math.max(
    0,
    Number($("scanQuantity")?.value || 0)
  );

  const unit = $("scanQuantityUnit")?.value || "g";
  const basis = $("scanNutritionBasis")?.value || "g";
  const pieceWeight = Number($("scanPieceWeight")?.value || 0);
  const effectiveQuantity = unit === "piece" ? quantity * pieceWeight : quantity;
  const factor = effectiveQuantity / 100;

  const kcal =
    Number($("scanCalories")?.value || 0) * factor;

  const protein =
    Number($("scanProtein")?.value || 0) * factor;

  const carbs =
    Number($("scanCarbs")?.value || 0) * factor;

  const fat =
    Number($("scanFat")?.value || 0) * factor;

  setText(
    "scanPreview",
    `Pour ${number(quantity, 1)} ${unit === "piece" ? "pièce(s)" : unit} : ${number(kcal, 0)} kcal · ` +
    `${number(protein)} g protéines · ${number(carbs)} g glucides · ` +
    `${number(fat)} g lipides`
  );
}

/* =====================================================
   BIBLIOTHÈQUE ALIMENTAIRE PERSONNELLE
===================================================== */

async function loadFoodLibrary() {
  if (!client || !currentUser) return false;

  const { data, error } = await client
    .from("food_products")
    .select("id,user_id,name,brand,barcode,serving_basis_g,serving_basis_value,serving_basis_unit,nutrition_basis_unit,piece_weight_g,kcal,protein_g,carbs_g,fat_g,sugars_g,fiber_g,source,ingredients_text")
    .eq("user_id", currentUser.id)
    .order("name", { ascending: true });

  if (error) {
    console.error("Erreur bibliothèque alimentaire :", error);
    showMessage("libraryMessage", `Chargement impossible : ${error.message}`, true);
    return false;
  }

  libraryProducts = (data || []).slice().sort((a, b) =>
    String(a.name || "").localeCompare(String(b.name || ""), "fr", { sensitivity: "base", numeric: true })
  );
  renderFoodLibrary();
  return true;
}

function renderFoodLibrary() {
  const host = $("foodLibrary");
  if (!host) return;
  const term = ($("librarySearch")?.value || "").trim().toLocaleLowerCase("fr");
  const filtered = libraryProducts.filter(product =>
    [product.name, product.brand, product.barcode]
      .some(value => String(value || "").toLocaleLowerCase("fr").includes(term))
  ).sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "fr", { sensitivity: "base", numeric: true }));

  setText("libraryCount", `${libraryProducts.length} produit${libraryProducts.length > 1 ? "s" : ""}`);
  setText("librarySummaryCount", `${libraryProducts.length} aliment${libraryProducts.length > 1 ? "s" : ""}`);
  if (!filtered.length) {
    host.innerHTML = libraryProducts.length
      ? '<p class="muted library-empty">Aucun produit ne correspond à cette recherche.</p>'
      : '<p class="muted library-empty">Ta bibliothèque est vide. Après un scan ou une saisie manuelle, utilise « Ajouter à ma bibliothèque » pour conserver un aliment.</p>';
    return;
  }

  host.innerHTML = filtered.map(product => `
    <div class="library-item">
      <div class="library-item-info">
        <strong>${escapeHTML(product.name)}</strong>
        ${bloatingRiskMarkup(product.name, null, product.ingredients_text)}
        <small>${escapeHTML(product.brand || "Sans marque")} · ${number(product.kcal, 0)} kcal · ${number(product.protein_g)} g protéines / 100 ${product.nutrition_basis_unit || "g"}</small>
      </div>
      <div class="library-item-actions">
        <button class="library-action add" type="button" aria-label="Ajouter ${escapeHTML(product.name)} au journal" title="Ajouter au journal" data-use-food="${escapeHTML(product.id)}">＋</button>
        <button class="library-action edit" type="button" aria-label="Modifier ${escapeHTML(product.name)}" title="Modifier" data-edit-library="${escapeHTML(product.id)}">Modifier</button>
        <button class="library-action remove" type="button" aria-label="Retirer ${escapeHTML(product.name)} de la bibliothèque" title="Retirer de la bibliothèque" data-delete-library="${escapeHTML(product.id)}">−</button>
      </div>
    </div>
  `).join("");

  host.querySelectorAll("[data-use-food]").forEach(button =>
    button.addEventListener("click", () => addLibraryProductToJournal(button.dataset.useFood)));
  host.querySelectorAll("[data-delete-library]").forEach(button =>
    button.addEventListener("click", () => deleteLibraryProduct(button.dataset.deleteLibrary)));
  host.querySelectorAll("[data-edit-library]").forEach(button =>
    button.addEventListener("click", () => openLibraryEditor(button.dataset.editLibrary)));
}

function openLibraryEditor(id) {
  const product = libraryProducts.find(item => item.id === id);
  if (!product) return;
  const dialog = $("libraryEditDialog");
  if (!dialog) return;
  $("editLibraryId").value = product.id;
  $("editLibraryName").value = product.name || "";
  $("editLibraryBrand").value = product.brand || "";
  $("editLibraryUnit").value = product.serving_basis_unit || "g";
  $("editLibraryBasis").value = product.nutrition_basis_unit || "g";
  $("editLibraryServing").value = product.serving_basis_value ?? 100;
  $("editLibraryPieceWeight").value = product.piece_weight_g ?? "";
  $("editLibraryKcal").value = product.kcal ?? 0;
  $("editLibraryProtein").value = product.protein_g ?? 0;
  $("editLibraryCarbs").value = product.carbs_g ?? 0;
  $("editLibraryFat").value = product.fat_g ?? 0;
  $("editLibrarySugars").value = product.sugars_g ?? 0;
  $("editLibraryFiber").value = product.fiber_g ?? 0;
  showMessage("editLibraryMessage", "");
  dialog.classList.remove("hidden");
  dialog.setAttribute("aria-hidden", "false");
  $("editLibraryName").focus();
}

function closeLibraryEditor() {
  const dialog = $("libraryEditDialog");
  dialog?.classList.add("hidden");
  dialog?.setAttribute("aria-hidden", "true");
}

async function saveLibraryEditor(event) {
  event.preventDefault();
  const id = $("editLibraryId").value;
  const product = libraryProducts.find(item => item.id === id);
  if (!product || !client || !currentUser) return;
  const name = $("editLibraryName").value.trim();
  const unit = $("editLibraryUnit").value;
  const basis = $("editLibraryBasis").value;
  const serving = Number($("editLibraryServing").value);
  const pieceWeight = Number($("editLibraryPieceWeight").value || 0);
  const fields = ["Kcal", "Protein", "Carbs", "Fat", "Sugars", "Fiber"];
  const ids = ["editLibraryKcal", "editLibraryProtein", "editLibraryCarbs", "editLibraryFat", "editLibrarySugars", "editLibraryFiber"];
  const values = ids.map(id => Number($(id).value));
  if (!name || !Number.isFinite(serving) || serving <= 0 || values.some(value => !Number.isFinite(value) || value < 0)) {
    showMessage("editLibraryMessage", "Vérifie le nom, la portion et les valeurs nutritionnelles.", true); return;
  }
  if ((unit === "ml" && basis !== "ml") || (unit !== "ml" && basis !== "g")) {
    showMessage("editLibraryMessage", "L'unité de consommation et la base nutritionnelle ne sont pas cohérentes.", true); return;
  }
  if (unit === "piece" && (!Number.isFinite(pieceWeight) || pieceWeight <= 0)) {
    showMessage("editLibraryMessage", "Indique le poids d'une pièce en grammes.", true); return;
  }
  const save = $("saveLibraryEdit");
  save.disabled = true;
  try {
    const { error } = await client.from("food_products").update({
      name, brand: $("editLibraryBrand").value.trim() || null,
      serving_basis_value: serving, serving_basis_unit: unit,
      nutrition_basis_unit: basis, piece_weight_g: unit === "piece" ? pieceWeight : null,
      kcal: values[0], protein_g: values[1], carbs_g: values[2], fat_g: values[3],
      sugars_g: values[4], fiber_g: values[5]
    }).eq("id", id).eq("user_id", currentUser.id);
    if (error) throw error;
    closeLibraryEditor();
    await loadFoodLibrary();
    showMessage("libraryMessage", `${name} a été modifié dans ta bibliothèque.`);
  } catch (error) {
    showMessage("editLibraryMessage", `Modification impossible : ${error.message}`, true);
  } finally { save.disabled = false; }
}

async function saveScannedToLibrary() {
  if (!client || !currentUser || !scannedProductData) {
    showMessage("scanSaveMessage", "Aucun produit scanné à enregistrer.", true);
    return;
  }

  const product = scannedProductData;
  const name = product.name.trim();
  const brand = product.brand.trim();
  if (!name) {
    showMessage("scanSaveMessage", "Le produit doit avoir un nom.", true);
    return;
  }

  const button = $("saveScannedToLibrary");
  button.disabled = true;
  showMessage("scanSaveMessage", "Vérification des doublons…");

  try {
    let duplicateQuery = client.from("food_products").select("id,name").eq("user_id", currentUser.id);
    if (product.barcode) {
      duplicateQuery = duplicateQuery.eq("barcode", product.barcode);
    } else {
      duplicateQuery = duplicateQuery.eq("name", name);
      duplicateQuery = brand
        ? duplicateQuery.eq("brand", brand)
        : duplicateQuery.is("brand", null);
    }
    const { data: duplicates, error: duplicateError } = await duplicateQuery.limit(1);
    if (duplicateError) throw duplicateError;

    if (duplicates?.length) {
      showMessage("scanSaveMessage", "Ce produit est déjà dans ta bibliothèque. Tu peux le retrouver dans la liste ci-dessous.");
      await loadFoodLibrary();
      return;
    }

    const row = {
      user_id: currentUser.id,
      name,
      brand: brand || null,
      barcode: product.barcode || null,
      serving_basis_g: 100,
      serving_basis_value: Number($("scanQuantity").value || 100),
      serving_basis_unit: $("scanQuantityUnit").value,
      nutrition_basis_unit: $("scanNutritionBasis").value,
      piece_weight_g: $("scanQuantityUnit").value === "piece" ? Number($("scanPieceWeight").value || 0) : null,
      kcal: Number($("scanCalories").value),
      protein_g: Number($("scanProtein").value),
      carbs_g: Number($("scanCarbs").value),
      fat_g: Number($("scanFat").value),
      sugars_g: Number(product.sugars || 0),
      fiber_g: Number(product.fiber || 0),
      ingredients_text: product.ingredients_text || null,
      source: "openfoodfacts"
    };

    const { error } = await client.from("food_products").insert(row);
    if (error) throw error;

    await loadFoodLibrary();
    showMessage("scanSaveMessage", "Produit ajouté à ta bibliothèque. Il n'a pas été ajouté au journal.");
  } catch (error) {
    console.error("Ajout bibliothèque :", error);
    showMessage("scanSaveMessage", `Ajout impossible : ${error.message}`, true);
  } finally {
    button.disabled = false;
  }
}

async function saveManualFoodToLibrary() {
  if (!client || !currentUser) {
    showMessage("foodMessage", "Connecte-toi pour enregistrer un aliment dans ta bibliothèque.", true);
    return;
  }

  const button = $("saveManualFoodToLibrary");
  const name = $("foodName")?.value.trim() || "";
  const unit = $("foodQuantityUnit")?.value || "g";
  const basis = $("foodNutritionBasis")?.value || "g";
  const quantityRaw = $("foodQuantity")?.value.trim() || "";
  const quantity = quantityRaw === "" ? null : Number(quantityRaw);
  const pieceWeight = Number($("foodPieceWeight")?.value || 0);
  const kcalRaw = $("foodKcal")?.value.trim() || "";
  const proteinRaw = $("foodProtein")?.value.trim() || "";
  const carbsRaw = $("foodCarbs")?.value.trim() || "0";
  const fatRaw = $("foodFat")?.value.trim() || "0";
  const nutritionValues = [kcalRaw, proteinRaw, carbsRaw, fatRaw].map(Number);

  if (!name) {
    showMessage("foodMessage", "Indique le nom de l’aliment avant de l’ajouter à la bibliothèque.", true);
    $("foodName")?.focus();
    return;
  }

  if ([kcalRaw, proteinRaw].some(value => value === "") ||
      nutritionValues.some(value => !Number.isFinite(value) || value < 0)) {
    showMessage("foodMessage", "Renseigne des valeurs nutritionnelles valides (kcal et protéines obligatoires).", true);
    return;
  }

  if (quantityRaw !== "" && (!Number.isFinite(quantity) || quantity <= 0)) {
    showMessage("foodMessage", "La quantité indiquée doit être supérieure à zéro.", true);
    return;
  }

  if (unit === "piece" && (!Number.isFinite(pieceWeight) || pieceWeight <= 0)) {
    showMessage("foodMessage", "Indique le poids d’une pièce pour pouvoir réutiliser cet aliment.", true);
    $("foodPieceWeight")?.focus();
    return;
  }

  if ((unit === "ml" && basis !== "ml") || (unit !== "ml" && basis !== "g")) {
    showMessage("foodMessage", "Vérifie l’unité des valeurs nutritionnelles (100 g ou 100 ml).", true);
    return;
  }

  if (button) button.disabled = true;
  showMessage("foodMessage", "Vérification de la bibliothèque…");

  try {
    const { data: existingProducts, error: lookupError } = await client
      .from("food_products")
      .select("id,name")
      .eq("user_id", currentUser.id);

    if (lookupError) throw lookupError;

    const normalizedName = name.toLocaleLowerCase("fr").trim();
    const duplicate = (existingProducts || []).find(product =>
      String(product.name || "").toLocaleLowerCase("fr").trim() === normalizedName
    );

    if (duplicate) {
      await loadFoodLibrary();
      showMessage("foodMessage", "Cet aliment est déjà présent dans ta bibliothèque. Aucun doublon n’a été créé.", true);
      return;
    }

    const defaultServing = quantity && quantity > 0
      ? quantity
      : unit === "piece" ? 1 : unit === "ml" ? 250 : 100;

    const row = {
      user_id: currentUser.id,
      name,
      brand: null,
      barcode: null,
      serving_basis_g: 100,
      serving_basis_value: defaultServing,
      serving_basis_unit: unit,
      nutrition_basis_unit: basis,
      piece_weight_g: unit === "piece" ? pieceWeight : null,
      kcal: nutritionValues[0],
      protein_g: nutritionValues[1],
      carbs_g: nutritionValues[2],
      fat_g: nutritionValues[3],
      sugars_g: 0,
      fiber_g: 0,
      source: "manual"
    };

    const { error: insertError } = await client
      .from("food_products")
      .insert(row);

    if (insertError) throw insertError;

    const refreshed = await loadFoodLibrary();
    showMessage(
      "foodMessage",
      refreshed
        ? "Aliment ajouté à ta bibliothèque. Il n’a pas été ajouté au journal."
        : "Aliment enregistré, mais la bibliothèque n’a pas pu être actualisée."
    );
  } catch (error) {
    console.error("Ajout manuel à la bibliothèque :", error);
    showMessage("foodMessage", `Ajout à la bibliothèque impossible : ${error.message}`, true);
  } finally {
    if (button) button.disabled = false;
  }
}

async function addLibraryProductToJournal(id) {
  const product = libraryProducts.find(item => item.id === id);
  if (!product) return;
  const unit = product.serving_basis_unit || "g";
  const basis = product.nutrition_basis_unit || "g";
  if ((unit === "ml" && basis !== "ml") || (unit !== "ml" && basis !== "g")) {
    alert("Les unités enregistrées pour cet aliment ne sont pas cohérentes. Modifie-le dans la bibliothèque avant de l'ajouter.");
    return;
  }
  const suggested = product.serving_basis_value || product.serving_basis_g || (unit === "ml" ? 250 : 100);
  const raw = prompt(`Quantité consommée de « ${product.name} » en ${unit === "piece" ? "pièce(s)" : unit} :`, String(suggested));
  if (raw === null) return;
  const quantity = Number(raw.replace(",", "."));
  if (!Number.isFinite(quantity) || quantity <= 0) { alert("Indique une quantité supérieure à 0."); return; }
  let pieceWeight = Number(product.piece_weight_g || 0);
  if (unit === "piece" && pieceWeight <= 0) {
    const weightRaw = prompt("Poids d’une pièce en grammes (nécessaire au calcul) :", "");
    if (weightRaw === null) return;
    pieceWeight = Number(weightRaw.replace(",", "."));
    if (!Number.isFinite(pieceWeight) || pieceWeight <= 0) { alert("Poids par pièce invalide."); return; }
  }
  const nutritionQuantity = unit === "piece" ? quantity * pieceWeight : quantity;
  const factor = nutritionQuantity / 100;
  const row = {
    user_id: currentUser.id, product_id: product.id,
    product_name_snapshot: product.name,
    quantity_g: unit === "ml" ? null : nutritionQuantity,
    quantity_value: quantity, quantity_unit: unit,
    nutrition_basis_unit: basis,
    kcal: Number(product.kcal || 0) * factor,
    protein_g: Number(product.protein_g || 0) * factor,
    carbs_g: Number(product.carbs_g || 0) * factor,
    fat_g: Number(product.fat_g || 0) * factor,
    ingredients_text: product.ingredients_text || null
  };
  const { error } = await client.from("nutrition_logs").insert(row);
  if (error) { alert(`Impossible d'ajouter cet aliment : ${error.message}`); return; }
  await loadNutrition();
  showMessage("libraryMessage", `${product.name} ajouté au journal (${number(quantity, 1)} ${unit === "piece" ? "pièce(s)" : unit}).`);
}

async function deleteLibraryProduct(id) {
  const product = libraryProducts.find(item => item.id === id);
  if (!product) return;
  if (!confirm(`Retirer « ${product.name} » de ta bibliothèque ? Les consommations déjà enregistrées ne seront pas supprimées.`)) return;

  const { error } = await client.from("food_products")
    .delete()
    .eq("id", id)
    .eq("user_id", currentUser.id);
  if (error) {
    showMessage("libraryMessage", `Suppression impossible : ${error.message}`, true);
    return;
  }
  await loadFoodLibrary();
  showMessage("libraryMessage", "Produit retiré de ta bibliothèque.");
}

/* =====================================================
   SCANNER : ENREGISTREMENT
===================================================== */

async function addScannedProduct() {
  const button = $("addScannedProduct");

  if (!client || !currentUser || !scannedProductData) {
    showMessage(
      "scanSaveMessage",
      "Session ou produit manquant.",
      true
    );

    return;
  }

  const quantityInput = $("scanQuantity");
  const quantity = Number(quantityInput.value);
  const unit = $("scanQuantityUnit").value;
  const basis = $("scanNutritionBasis").value;
  const pieceWeight = Number($("scanPieceWeight").value || 0);

  if (
    quantityInput.value.trim() === "" ||
    !Number.isFinite(quantity) ||
    quantity <= 0
  ) {
    showMessage(
      "scanSaveMessage",
      "Indique obligatoirement une quantité supérieure à 0 g.",
      true
    );

    quantityInput.focus();
    return;
  }

  const fields = [
    "scanCalories",
    "scanProtein",
    "scanCarbs",
    "scanFat"
  ];

  if (fields.some(id =>
    $(id).value.trim() === "" ||
    !Number.isFinite(Number($(id).value)) ||
    Number($(id).value) < 0
  )) {
    showMessage(
      "scanSaveMessage",
      "Vérifie les valeurs nutritionnelles.",
      true
    );

    return;
  }

  if (unit === "piece" && pieceWeight <= 0) { showMessage("scanSaveMessage", "Indique le poids d’une pièce.", true); return; }
  if ((unit === "ml") !== (basis === "ml")) { showMessage("scanSaveMessage", "L’unité de consommation doit correspondre à la base nutritionnelle (g ou ml).", true); return; }
  const nutritionQuantity = unit === "piece" ? quantity * pieceWeight : quantity;
  const factor = nutritionQuantity / 100;

  const row = {
    user_id: currentUser.id,
    product_name_snapshot: scannedProductData.name,
    quantity_g: unit === "ml" ? null : nutritionQuantity,
    quantity_value: quantity,
    quantity_unit: unit,
    nutrition_basis_unit: basis,
    kcal: Number($("scanCalories").value) * factor,
    protein_g: Number($("scanProtein").value) * factor,
    carbs_g: Number($("scanCarbs").value) * factor,
    fat_g: Number($("scanFat").value) * factor,
    ingredients_text: scannedProductData.ingredients_text || null
  };

  button.disabled = true;

  showMessage(
    "scanSaveMessage",
    "Enregistrement en cours…"
  );

  try {
    const { error } = await client
      .from("nutrition_logs")
      .insert(row);

    if (error) throw error;

    const productName = scannedProductData.name;

    scannedProductData = null;

    const refreshed = await loadNutrition();

    if (!refreshed) {
      showMessage(
        "scanSaveMessage",
        "Produit enregistré, mais actualisation des macros impossible. Utilise Actualiser.",
        true
      );

      return;
    }

    showMessage(
      "scanSaveMessage",
      `${productName} (${quantity} ${unit === "piece" ? "pièce(s)" : unit}) ajouté au journal.`
    );

    setTimeout(() => {
      $("scannedProduct")?.classList.add("hidden");
    }, 2500);

  } catch (error) {
    console.error("Erreur enregistrement scanner :", error);

    showMessage(
      "scanSaveMessage",
      `Échec de l'enregistrement : ${error.message}`,
      true
    );

  } finally {
    button.disabled = false;
  }
}

/* =====================================================
   SCANNER : ANNULATION
===================================================== */

function cancelScannedProduct() {
  scannedProductData = null;

  $("scannedProduct")?.classList.add("hidden");
  $("scannerPanel")?.classList.add("hidden");

  showMessage("scanSaveMessage", "");
}

/* =====================================================
   SYNCHRONISATION GARMIN ET HEVY
===================================================== */

async function runProviderSync(provider) {
  const config = {
    garmin: {
      buttonId: "garminSync",
      messageId: "garminMessage",
      functionName: "garmin-sync",
      label: "Garmin"
    },
    hevy: {
      buttonId: "hevySync",
      messageId: "hevyMessage",
      functionName: "hevy-sync",
      label: "Hevy"
    }
  }[provider];

  if (!config || !client || !currentUser) {
    throw new Error("Session utilisateur indisponible.");
  }

  const button = $(config.buttonId);
  if (button) button.disabled = true;
  showMessage(config.messageId, `Synchronisation ${config.label} en cours…`);

  try {
    const { data: sessionData, error: sessionError } =
      await client.auth.getSession();

    if (sessionError) throw sessionError;

    const token = sessionData.session?.access_token;
    if (!token) throw new Error("Session expirée. Reconnecte-toi.");

    const { data, error } = await client.functions.invoke(
      config.functionName,
      {
        headers: {
          Authorization: `Bearer ${token}`
        }
      }
    );

    if (error) {
      let detail = error.message || "Erreur de synchronisation.";
      if (error.context && typeof error.context.json === "function") {
        try {
          const body = await error.context.json();
          if (body?.error) detail = body.error;
        } catch (_) {
          // Conserver le message Supabase si la réponse n'est pas JSON.
        }
      }
      throw new Error(detail);
    }

    if (data?.error) throw new Error(data.error);

    const count = Number(
      data?.inserted ?? data?.imported ?? data?.records_inserted ?? 0
    );
    const received = Number(
      data?.received ?? data?.records_received ?? 0
    );

    showMessage(
      config.messageId,
      data?.message ||
        `${config.label} : synchronisation terminée. ${count} nouvelle(s) entrée(s), ${received} reçue(s).`
    );

    if (provider === "hevy") {
      await loadWorkouts();
    } else if (provider === "garmin") {
      await Promise.allSettled([loadGarminDailyEnergy(), loadRecoveryMetrics()]);
    }

    await loadProviderConnectionStatus(provider);
    return data;
  } catch (error) {
    console.error(`Synchronisation ${config.label} :`, error);
    showMessage(
      config.messageId,
      error.message || `Échec de la synchronisation ${config.label}.`,
      true
    );
    throw error;
  } finally {
    if (button) button.disabled = false;
  }
}

async function loadProviderConnectionStatus(provider) {
  if (!client || !currentUser) return false;

  const statusId = provider === "garmin" ? "garminStatus" : "hevyStatus";
  const { data, error } = await client
    .from("provider_connections")
    .select("connection_status,last_sync_at,last_sync_status")
    .eq("user_id", currentUser.id)
    .eq("provider", provider)
    .maybeSingle();

  if (error) {
    console.warn(`Statut ${provider} indisponible :`, error.message);
    return false;
  }

  const status = data?.connection_status === "connected"
    ? "Connecté"
    : data?.connection_status === "error"
      ? "Erreur de synchronisation"
      : "Configuration en attente";

  setText(statusId, status);
  return true;
}

async function syncGarmin() {
  try {
    await runProviderSync("garmin");
  } catch (_) {
    // Le message détaillé est affiché dans la carte Garmin.
  }
}

async function syncHevy() {
  try {
    await runProviderSync("hevy");
  } catch (_) {
    // Le message détaillé est affiché dans la carte Hevy.
  }
}

/* =====================================================
   WITHINGS : CONNEXION
===================================================== */

async function connectWithings() {
  showMessage(
    "withingsMessage",
    "Ouverture de la connexion Withings…"
  );

  const { data: sessionData } = await client.auth.getSession();
  const token = sessionData.session?.access_token;

  if (!token) {
    showMessage(
      "withingsMessage",
      "Session expirée. Reconnecte-toi.",
      true
    );

    return;
  }

  const { data, error } = await client.functions.invoke(
    "withings-connect",
    {
      headers: {
        Authorization: `Bearer ${token}`
      }
    }
  );

  if (error || !data?.url) {
    console.error(error, data);

    showMessage(
      "withingsMessage",
      error?.message || "Impossible de démarrer la connexion.",
      true
    );

    return;
  }

  window.location.href = data.url;
}

/* =====================================================
   WITHINGS : SYNCHRONISATION
===================================================== */

async function syncWithings() {
  const button = $("withingsSync");
  if (!button) return;

  button.disabled = true;

  showMessage(
    "withingsMessage",
    "Synchronisation Withings en cours…"
  );

  try {
    const { data: sessionData } = await client.auth.getSession();
    const token = sessionData.session?.access_token;

    if (!token) {
      throw new Error("Session expirée. Reconnecte-toi.");
    }

    const { data, error } = await client.functions.invoke(
      "withings-sync",
      {
        headers: {
          Authorization: `Bearer ${token}`
        }
      }
    );

    if (error) throw error;

    showMessage(
      "withingsMessage",
      data?.message ||
      `${data?.imported ?? 0} mesure(s) synchronisée(s).`
    );

    await loadWithings();

  } catch (error) {
    console.error("Synchronisation Withings", error);

    showMessage(
      "withingsMessage",
      error.message || "Erreur de synchronisation.",
      true
    );

  } finally {
    button.disabled = false;
  }
}

/* =====================================================
   DÉMARRAGE DE L'APPLICATION
===================================================== */

document.addEventListener("DOMContentLoaded", init);
