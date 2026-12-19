import { createWizard, mergeQuantity, quantityForNew } from "./wizard.js";

const APP_CONFIG = {
  supabaseUrl: "https://cnkznpkvwoqxaiywwmhr.supabase.co",
  supabaseAnonKey: "sb_publishable_xlNQ_QudJNUlMLjWpr0iJA_YgO87tox",
  supabaseSchema: "shopping_list",
  householdId: "shared-household",
  passcode: ""
};

const inHub = window !== window.parent;
if (inHub) document.documentElement.setAttribute("data-hub", "");

let sbClient = null;
let accessToken = null;
let currentUserId = null;
let currentUserName = "";

// Offline-first auth. The list is local-first, so a missing or expired login never blocks
// opening the app: it only pauses syncing until a session can be restored.
const EVER_SIGNED_IN_KEY = "shopping_list_ever_signed_in";
const LAST_USER_KEY = "shopping_list_last_user";
const NETWORK_TIMEOUT_MS = 10000;
let authNeeded = false;
let lastReauthAt = 0;

if (window.supabase && APP_CONFIG.supabaseUrl && APP_CONFIG.supabaseAnonKey) {
  sbClient = window.supabase.createClient(APP_CONFIG.supabaseUrl, APP_CONFIG.supabaseAnonKey);
}

// The page starts on a spinner, not the sign-in form, so a returning user whose login is being
// restored in the background never sees an empty login box flash up first.
function hideAuthLoading() {
  document.getElementById("auth-loading")?.classList.add("hidden");
}

function setAuthedUI(authed) {
  const gate = document.getElementById("auth-gate");
  const shell = document.getElementById("app-shell");
  hideAuthLoading();
  if (gate) gate.classList.toggle("hidden", authed);
  if (shell) shell.classList.toggle("hidden", !authed);
  // A returning user can always go back to their saved list without signing in.
  const skip = document.getElementById("auth-skip-btn");
  if (skip) skip.style.display = !authed && everSignedIn() ? "block" : "none";
}

// Friendly name for "who added this": explicit name if set, else the part of the email before "@".
function displayNameFor(user) {
  const meta = user?.user_metadata || {};
  const raw = meta.full_name || meta.name || (user?.email || "").split("@")[0].split(/[._+-]/)[0] || "";
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : "";
}

function everSignedIn() {
  try {
    if (localStorage.getItem(EVER_SIGNED_IN_KEY) === "1") return true;
    // Devices signed in before this flag existed still hold the Supabase session key.
    return Object.keys(localStorage).some((k) => /^sb-.+-auth-token/.test(k));
  } catch {
    return false;
  }
}

function applySession(session) {
  const changedUser = session.user?.id !== currentUserId;
  accessToken = session.access_token;
  currentUserId = session.user?.id || null;
  currentUserName = displayNameFor(session.user);
  if (changedUser) {
    try {
      localStorage.setItem(EVER_SIGNED_IN_KEY, "1");
      localStorage.setItem(LAST_USER_KEY, JSON.stringify({ id: currentUserId, name: currentUserName }));
    } catch {
      /* storage unavailable */
    }
  }
  setAuthNeeded(false);
}

// Without a session (offline) fall back to who last signed in, so "added by" still works.
function restoreRememberedUser() {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_USER_KEY) || "null");
    if (!saved) return;
    currentUserId = currentUserId || saved.id || null;
    currentUserName = currentUserName || saved.name || "";
  } catch {
    /* ignore a corrupt entry */
  }
}

let authPromptShown = false;
function setAuthNeeded(value) {
  if (authNeeded === value) return;
  authNeeded = value;
  renderSyncBar();
  // The stored login was rejected and can't be restored silently, so sign-in really is needed:
  // show it (once per launch; "Back to my list" keeps the saved list usable).
  if (value && !authPromptShown && navigator.onLine) {
    authPromptShown = true;
    setAuthedUI(false);
  }
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), ms); })
  ]).finally(() => clearTimeout(timer));
}

// Quietly gets a fresh session using the stored refresh token (never a stored password).
// Returns true when signed in. Only flags "sign in needed" when the server rejects the
// refresh token; being offline or timing out just means "try again later".
async function trySilentReauth(force = false) {
  if (!sbClient) return false;
  if (!force && Date.now() - lastReauthAt < 15000) return Boolean(accessToken);
  lastReauthAt = Date.now();
  try {
    const { data: { session } } = await withTimeout(sbClient.auth.getSession(), NETWORK_TIMEOUT_MS);
    if (session) {
      applySession(session);
      return true;
    }
    const { data, error } = await withTimeout(sbClient.auth.refreshSession(), NETWORK_TIMEOUT_MS);
    if (data?.session) {
      applySession(data.session);
      state.supabaseReachable = true;
      return true;
    }
    const networkProblem = error && (error.name === "AuthRetryableFetchError" || /fetch|network|timeout/i.test(error.message || ""));
    if (networkProblem) state.supabaseReachable = false;
    else if (error) setAuthNeeded(true);
  } catch {
    /* offline or slow: stay on local data and retry on the next sync */
    state.supabaseReachable = false;
  }
  renderSyncBar();
  return false;
}

async function refreshAccessToken() {
  if (!sbClient) return;
  const { data: { session } } = await sbClient.auth.getSession();
  if (session) applySession(session);
}
const APP_VERSION = "v174";

const SECTIONS = [
  "Fruit and Veg",
  "Meat",
  "Fish",
  "Deli",
  "Dairy",
  "Canned Good and Spices",
  "Snacks",
  "Drinks",
  "Coffee and Tea",
  "Cereal",
  "Bakery",
  "Frozen",
  "Household and Cleaning",
  "Toiletries"
];

const SECTION_KEYWORDS = {
  "Fruit and Veg": ["apple", "banana", "berries", "broccoli", "carrot", "lettuce", "onion", "potato", "tomato"],
  Meat: ["beef", "chicken", "lamb", "mince", "pork", "steak", "sausages", "bacon", "turkey"],
  Fish: ["cod", "haddock", "prawn", "salmon", "tuna", "fish"],
  Deli: ["ham", "salami", "prosciutto", "olives", "deli"],
  Dairy: ["milk", "cheese", "butter", "yoghurt", "cream", "eggs"],
  "Canned Good and Spices": ["beans", "chickpeas", "tomatoes", "canned", "pepper", "paprika", "cumin", "spice"],
  Snacks: ["crisps", "chips", "nuts", "cracker", "snack", "chocolate", "biscuits"],
  Drinks: ["juice", "water", "soda", "cola", "drink", "lemonade", "squash"],
  Cereal: ["cereal", "granola", "oats", "muesli", "cornflakes"],
  "Coffee and Tea": ["coffee", "tea", "espresso", "decaf"],
  Bakery: ["bread", "bagel", "roll", "croissant", "cake", "muffin"],
  Frozen: ["frozen", "ice cream", "peas"],
  "Household and Cleaning": ["detergent", "bleach", "cleaner", "washing up", "bin bags", "sponges"],
  Toiletries: ["toothpaste", "shampoo", "soap", "deodorant", "toilet paper", "razor"]
};

const ADD_CARD_COLLAPSED_KEY = "shopping_list_add_card_collapsed";
const SHOP_HINT_SEEN_KEY = "shopping_list_shop_hint_seen";
const WIZARD_HINT_SEEN_KEY = "shopping_list_wizard_hint_seen";

const state = {
  items: [],
  suggestions: [],
  suggestionIndex: [],
  pending: [],
  conflictQueue: [],
  syncing: false,
  online: navigator.onLine,
  supabaseReachable: true,
  lastSyncError: "",
  lastSyncAt: null,
  lastAction: null,
  dbFilterQuery: "",
  meals: [],
  mealItems: [],
  mealDraftItems: [],
  addMode: "item",
  selectedAddMealId: null,
  editingMealId: null,
  mealEditDraftItems: [],
  // Shared across devices via the list_settings table: "small" shows only items
  // flagged small_shop (added during a small shop); "big" shows everything else.
  shopMode: "big",
  shopModeUpdatedAt: null
};

const el = {
  syncBar: document.getElementById("sync-bar"),
  syncText: document.getElementById("sync-text"),
  syncMeta: document.getElementById("sync-meta"),
  sectionsContainer: document.getElementById("sections-container"),
  sectionSelect: document.getElementById("item-section"),

  addCard: document.querySelector(".add-card"),
  addForm: document.getElementById("add-form"),
  addFabBtn: document.getElementById("add-fab-btn"),
  addModeItemBtn: document.getElementById("add-mode-item-btn"),
  addModeMealBtn: document.getElementById("add-mode-meal-btn"),
  addItemPane: document.getElementById("add-item-pane"),
  addMealPane: document.getElementById("add-meal-pane"),
  addMealList: document.getElementById("add-meal-list"),
  addSelectedMealBtn: document.getElementById("add-selected-meal-btn"),
  optionsFabBtn: document.getElementById("options-fab-btn"),
  optionsMenu: document.getElementById("options-menu"),
  itemName: document.getElementById("item-entry"),
  itemQty: document.getElementById("item-qty"),
  itemOptions: document.getElementById("item-options"),

  topUndoBtn: document.getElementById("top-undo-btn"),
  checkAllBtn: document.getElementById("check-all-btn"),
  shopModeBtn: document.getElementById("shop-mode-btn"),
  wizardBtn: document.getElementById("wizard-btn"),
  shopModeBanner: document.getElementById("shop-mode-banner"),
  shopHintModal: document.getElementById("shop-hint-modal"),
  shopHintOkBtn: document.getElementById("shop-hint-ok-btn"),
  wizardHintModal: document.getElementById("wizard-hint-modal"),
  wizardHintOkBtn: document.getElementById("wizard-hint-ok-btn"),
  addOtherShopBtn: document.getElementById("add-other-shop-btn"),
  shopModeText: document.getElementById("shop-mode-text"),
  shopModeSwitchBtn: document.getElementById("shop-mode-switch-btn"),
  addFavouritesBtn: document.getElementById("add-favourites-btn"),
  manageMealsBtn: document.getElementById("manage-meals-btn"),

  checkedModal: document.getElementById("checked-modal"),
  checkedList: document.getElementById("checked-list"),
  checkedFilterInput: document.getElementById("checked-filter-input"),
  showCheckedBtn: document.getElementById("show-checked-btn"),
  closeCheckedBtn: document.getElementById("close-checked-btn"),
  dbFeedback: document.getElementById("db-feedback"),

  checkToast: document.getElementById("check-toast"),
  checkToastText: document.getElementById("check-toast-text"),

  conflictModal: document.getElementById("conflict-modal"),
  conflictMessage: document.getElementById("conflict-message"),
  closeConflictBtn: document.getElementById("close-conflict-btn"),
  resolveConflictBtn: document.getElementById("resolve-conflict-btn"),

  releaseBanner: document.getElementById("release-banner"),
  releaseBannerText: document.getElementById("release-banner-text"),
  releaseRefreshBtn: document.getElementById("release-refresh-btn"),
  appVersion: document.getElementById("app-version"),

  appShell: document.querySelector(".app-shell"),
  mealEditorModal: document.getElementById("meal-editor-modal"),
  closeMealEditorBtn: document.getElementById("close-meal-editor-btn"),
  mealEditorForm: document.getElementById("meal-editor-form"),
  mealNameInput: document.getElementById("meal-name-input"),
  mealItemEntry: document.getElementById("meal-item-entry"),
  mealItemOptions: document.getElementById("meal-item-options"),
  mealItemSection: document.getElementById("meal-item-section"),
  mealItemAddBtn: document.getElementById("meal-item-add-btn"),
  mealDraftList: document.getElementById("meal-draft-list"),
  saveMealBtn: document.getElementById("save-meal-btn"),
  mealEditorList: document.getElementById("meal-editor-list"),
  openAddMealPopupBtn: document.getElementById("open-add-meal-popup-btn"),
  addMealPopup: document.getElementById("add-meal-popup"),
  closeAddMealPopupBtn: document.getElementById("close-add-meal-popup-btn"),
  mealEditPopup: document.getElementById("meal-edit-popup"),
  mealEditForm: document.getElementById("meal-edit-form"),
  mealEditNameInput: document.getElementById("meal-edit-name-input"),
  mealEditItemEntry: document.getElementById("meal-edit-item-entry"),
  mealEditItemOptions: document.getElementById("meal-edit-item-options"),
  mealEditItemSection: document.getElementById("meal-edit-item-section"),
  mealEditItemAddBtn: document.getElementById("meal-edit-item-add-btn"),
  mealEditDraftList: document.getElementById("meal-edit-draft-list"),
  mealEditDeleteBtn: document.getElementById("meal-edit-delete-btn"),
  mealEditCancelBtn: document.getElementById("meal-edit-cancel-btn")
};

const dbPromise = openDB();
let supabase = null;
let suggestionTimer = null;
let lastSuggestionQuery = "";
let suggestionActiveIndex = -1;
let mealSuggestionActiveIndex = -1;
let mealEditSuggestionActiveIndex = -1;
let checkToastTimer = null;
let checkToastMode = "undo";
let checkToastAction = null;
let dbFeedbackTimer = null;
let releaseCountdownTimer = null;
let releaseCountdownSeconds = 0;
let releaseWaitingWorker = null;
let releaseReloadPending = false;
let releaseControllerSeenAtBoot = false;
const RELEASE_COUNTDOWN_SECONDS = 5;
const CHECK_ACTION_DEDUPE_MS = 400;
const recentCheckActionByItemId = new Map();

init();

let appInitialised = false;
async function initApp() {
  if (appInitialised) return;
  appInitialised = true;
  guardPasscode();
  if (el.appVersion) el.appVersion.textContent = APP_VERSION;
  el.sectionSelect.innerHTML = SECTIONS.map((s) => `<option value="${s}">${s}</option>`).join("");
  el.mealItemSection.innerHTML = SECTIONS.map((s) => `<option value="${s}">${s}</option>`).join("");
  el.mealEditItemSection.innerHTML = SECTIONS.map((s) => `<option value="${s}">${s}</option>`).join("");
  bindEvents();
  await loadLocal();
  setAddCardCollapsed(true);
  setAddMode("item");
  await seedSuggestionsFromItems();
  render();
  renderSuggestions();

  initSupabase();
  syncNow();
  setInterval(syncNow, 15000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) syncNow();
  });

  initServiceWorkerReleaseFlow();
  // Ask the browser not to evict the saved list when storage is tight (best effort).
  navigator.storage?.persist?.().catch(() => {});
  showIntroHints();
}

// One-off intro popups for new features, shown one at a time and remembered per device.
function showIntroHints() {
  const hints = [
    { modal: el.shopHintModal, okBtn: el.shopHintOkBtn, key: SHOP_HINT_SEEN_KEY },
    { modal: el.wizardHintModal, okBtn: el.wizardHintOkBtn, key: WIZARD_HINT_SEEN_KEY }
  ];
  const showNext = () => {
    const hint = hints.shift();
    if (!hint) return;
    try {
      if (localStorage.getItem(hint.key)) {
        showNext();
        return;
      }
    } catch {
      return;
    }
    hint.modal.classList.add("is-open");
    hint.okBtn.addEventListener("click", () => {
      hint.modal.classList.remove("is-open");
      try {
        localStorage.setItem(hint.key, "1");
      } catch {
        /* storage unavailable: hint may show again next launch */
      }
      showNext();
    }, { once: true });
  };
  showNext();
}

async function init() {
  const signInForm = document.getElementById("sign-in-form");
  const authError = document.getElementById("auth-error");

  if (signInForm) {
    signInForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (authError) authError.textContent = "";
      const email = document.getElementById("sign-in-email").value;
      const password = document.getElementById("sign-in-password").value;
      const submitBtn = signInForm.querySelector('button[type="submit"]');
      if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "Signing in…"; }
      const { error } = await sbClient.auth.signInWithPassword({ email, password });
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "Sign In"; }
      if (error && authError) authError.textContent = error.message;
    });
  }

  // Safety net: never leave the spinner up for good if start-up stalls.
  setTimeout(hideAuthLoading, 15000);

  const skipBtn = document.getElementById("auth-skip-btn");
  if (skipBtn) skipBtn.addEventListener("click", () => setAuthedUI(true));

  if (sbClient) {
    sbClient.auth.onAuthStateChange((event, session) => {
      if (session) {
        applySession(session);
        setAuthedUI(true);
        // Defer to avoid Supabase internal lock in Safari
        setTimeout(() => initApp(), 0);
      } else if (everSignedIn()) {
        // Returning user: keep the local list usable and offer to sign in again.
        if (event === "SIGNED_OUT" && navigator.onLine) setAuthNeeded(true);
      } else if (navigator.onLine) {
        setAuthedUI(false);
      }
    });

    let session = null;
    try {
      ({ data: { session } } = await withTimeout(sbClient.auth.getSession(), NETWORK_TIMEOUT_MS));
    } catch {
      /* slow or no connection: fall through to the offline path below */
    }
    if (session) {
      applySession(session);
      setAuthedUI(true);
      await initApp();
    } else if (everSignedIn() || !navigator.onLine) {
      // Weak or no signal, or an expired login: open on the saved local copy and restore
      // the session in the background once a connection is available.
      restoreRememberedUser();
      setAuthedUI(true);
      await initApp();
      trySilentReauth(true).then((ok) => { if (ok) syncNow(); });
    } else {
      setAuthedUI(false);
    }
  } else {
    setAuthedUI(true);
    await initApp();
  }
}

function bindEvents() {
  window.addEventListener("online", () => {
    state.online = true;
    lastReauthAt = 0;
    renderSyncBar();
    syncNow();
  });

  el.syncBar.addEventListener("click", () => {
    if (authNeeded) setAuthedUI(false);
  });

  window.addEventListener("offline", () => {
    state.online = false;
    renderSyncBar();
  });

  el.addFabBtn.addEventListener("click", () => {
    setAddCardCollapsed(!el.addCard.classList.contains("is-collapsed"));
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter" || ev.isComposing) return;
    if (!el.addCard.classList.contains("is-collapsed")) return;
    if (el.appShell.classList.contains("hidden") || el.appShell.classList.contains("modal-focus")) return;
    const active = document.activeElement;
    const isInteractive =
      active &&
      (active.tagName === "INPUT" ||
        active.tagName === "TEXTAREA" ||
        active.tagName === "SELECT" ||
        active.tagName === "BUTTON" ||
        active.isContentEditable);
    if (isInteractive) return;
    ev.preventDefault();
    setAddCardCollapsed(false);
  });
  el.optionsFabBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const opening = el.optionsMenu.hidden;
    el.optionsMenu.hidden = !opening;
    document.body.classList.toggle("options-menu-open", opening);
  });
  el.optionsMenu.addEventListener("click", (ev) => ev.stopPropagation());
  document.addEventListener("click", () => {
    el.optionsMenu.hidden = true;
    document.body.classList.remove("options-menu-open");
  });

  el.addForm.addEventListener("submit", (e) => onAddItemSubmit(e));
  el.addOtherShopBtn.addEventListener("click", (e) => {
    // A type="button" skips native required-field validation, so check here.
    if (!el.itemName.value.trim()) {
      el.itemName.focus();
      return;
    }
    onAddItemSubmit(e, true);
  });
  el.addForm.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter" || ev.isComposing) return;
    if (state.addMode !== "item") return;
    if (el.addCard.classList.contains("is-collapsed")) return;
    if (el.itemName.value.trim()) return;
    ev.preventDefault();
    hideSuggestions();
    el.itemName.blur();
    setAddCardCollapsed(true);
  });
  el.itemName.addEventListener("input", scheduleSuggestionsRender);
  el.itemName.addEventListener("focus", renderSuggestions);
  el.itemName.addEventListener("keydown", onSuggestionKeyDown);
  el.itemName.addEventListener("blur", () => {
    // Allow option tap to register before hiding.
    setTimeout(hideSuggestions, 120);
  });

  el.topUndoBtn.addEventListener("click", async () => {
    if (!state.lastAction) return;
    await undoLastAction();
    showInfoToast("Undid last action");
    el.optionsMenu.hidden = true;
    document.body.classList.remove("options-menu-open");
  });
  const onShopModeToggle = () => {
    setShopMode(isSmallShop() ? "big" : "small");
    el.optionsMenu.hidden = true;
    document.body.classList.remove("options-menu-open");
  };
  el.shopModeBtn.addEventListener("click", onShopModeToggle);
  el.wizardBtn.addEventListener("click", () => {
    getWeeklyWizard().open();
    el.optionsMenu.hidden = true;
    document.body.classList.remove("options-menu-open");
  });
  el.shopModeSwitchBtn.addEventListener("click", onShopModeToggle);
  el.checkAllBtn.addEventListener("click", async () => {
    await checkAllActiveItems();
    el.optionsMenu.hidden = true;
    document.body.classList.remove("options-menu-open");
  });
  el.addFavouritesBtn.addEventListener("click", () => {
    addFavouritesToList();
    showInfoToast("Added favourite items");
    el.optionsMenu.hidden = true;
    document.body.classList.remove("options-menu-open");
  });
  el.addModeItemBtn.addEventListener("click", () => setAddMode("item"));
  el.addModeMealBtn.addEventListener("click", () => setAddMode("meal"));
  el.addSelectedMealBtn.addEventListener("click", async () => {
    if (!state.selectedAddMealId) return;
    await addMealToList(state.selectedAddMealId);
  });
  el.manageMealsBtn.addEventListener("click", () => {
    openMealEditor();
    el.optionsMenu.hidden = true;
    document.body.classList.remove("options-menu-open");
  });

  el.showCheckedBtn.addEventListener("click", () => {
    const open = el.checkedModal.classList.contains("is-open");
    if (open) {
      closeCheckedModal();
      return;
    }
    el.checkedModal.classList.add("is-open");
    el.appShell.classList.add("modal-focus");
    el.showCheckedBtn.textContent = "Hide Item Database";
    renderCheckedModal();
    el.optionsMenu.hidden = true;
    document.body.classList.remove("options-menu-open");
  });

  el.closeCheckedBtn.addEventListener("click", closeCheckedModal);
  el.closeMealEditorBtn.addEventListener("click", closeMealEditor);
  el.mealEditorForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    await saveNewMealFromEditor();
  });
  el.openAddMealPopupBtn.addEventListener("click", () => {
    openAddMealPopup();
  });
  el.closeAddMealPopupBtn.addEventListener("click", () => {
    closeAddMealPopup();
  });
  el.mealItemAddBtn.addEventListener("click", () => {
    addMealDraftItemFromInput();
  });
  el.mealItemEntry.addEventListener("input", () => {
    const q = el.mealItemEntry.value.trim().toLowerCase();
    const guessed = guessSection(q);
    if (guessed) el.mealItemSection.value = guessed;
    renderMealItemSuggestions();
  });
  el.mealItemEntry.addEventListener("keydown", onMealSuggestionKeyDown);
  el.mealItemEntry.addEventListener("focus", renderMealItemSuggestions);
  el.mealItemEntry.addEventListener("blur", () => {
    setTimeout(hideMealItemSuggestions, 120);
  });
  el.mealEditForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    await saveEditedMeal();
  });
  el.mealEditDeleteBtn.addEventListener("click", async () => {
    await deleteEditedMeal();
  });
  el.mealEditItemAddBtn.addEventListener("click", () => {
    addMealEditDraftItemFromInput();
  });
  el.mealEditItemEntry.addEventListener("input", () => {
    const q = el.mealEditItemEntry.value.trim().toLowerCase();
    const guessed = guessSection(q);
    if (guessed) el.mealEditItemSection.value = guessed;
    renderMealEditItemSuggestions();
  });
  el.mealEditItemEntry.addEventListener("keydown", onMealEditSuggestionKeyDown);
  el.mealEditItemEntry.addEventListener("focus", renderMealEditItemSuggestions);
  el.mealEditItemEntry.addEventListener("blur", () => {
    setTimeout(hideMealEditItemSuggestions, 120);
  });
  el.mealEditCancelBtn.addEventListener("click", () => {
    closeMealEditPopup();
  });
  if (el.checkedFilterInput) {
    el.checkedFilterInput.addEventListener("input", () => {
      state.dbFilterQuery = el.checkedFilterInput.value.trim();
      renderCheckedModal();
    });
  }

  el.checkToast.addEventListener("click", async () => {
    if (checkToastMode === "action") {
      const action = checkToastAction;
      hideCheckToast();
      if (action) await action();
      return;
    }
    if (checkToastMode === "undo") {
      if (!state.lastAction) return;
      await undoLastAction();
    }
    hideCheckToast();
  });

  el.closeConflictBtn.addEventListener("click", acknowledgeConflict);
  el.resolveConflictBtn.addEventListener("click", acknowledgeConflict);
  el.conflictMessage.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".conflict-keep-btn, .conflict-remove-btn");
    if (!btn) return;
    const index = Number(btn.getAttribute("data-index"));
    const action = btn.classList.contains("conflict-keep-btn") ? "keep" : "remove";
    resolveConflict(index, action);
  });

  el.releaseRefreshBtn.addEventListener("click", () => {
    startReleaseCountdown();
  });
}

async function initServiceWorkerReleaseFlow() {
  if (!("serviceWorker" in navigator)) return;
  releaseControllerSeenAtBoot = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", onServiceWorkerControllerChange);
  try {
    const registration = await navigator.serviceWorker.register("./sw.js");
    monitorServiceWorkerRegistration(registration);
    if (registration.waiting) onNewServiceWorkerReady(registration.waiting);
    setInterval(() => registration.update().catch(() => {}), 60000);
  } catch (err) {
    console.warn("Service worker registration failed", err);
  }
}

function monitorServiceWorkerRegistration(registration) {
  if (!registration) return;
  registration.addEventListener("updatefound", () => {
    const installing = registration.installing;
    if (!installing) return;
    installing.addEventListener("statechange", () => {
      if (installing.state === "installed" && navigator.serviceWorker.controller) {
        onNewServiceWorkerReady(registration.waiting || installing);
      }
    });
  });
}

function onNewServiceWorkerReady(waitingWorker) {
  releaseWaitingWorker = waitingWorker || releaseWaitingWorker;
  startReleaseCountdown();
}

function startReleaseCountdown() {
  if (releaseCountdownTimer || releaseReloadPending) return;
  releaseCountdownSeconds = RELEASE_COUNTDOWN_SECONDS;
  renderReleaseBanner();
  el.releaseBanner.hidden = false;
  requestServiceWorkerActivation();
  releaseCountdownTimer = setInterval(() => {
    releaseCountdownSeconds -= 1;
    renderReleaseBanner();
    if (releaseCountdownSeconds <= 0) {
      triggerReleaseReload();
    }
  }, 1000);
}

function requestServiceWorkerActivation() {
  try {
    releaseWaitingWorker?.postMessage({ type: "SKIP_WAITING" });
  } catch {}
}

function onServiceWorkerControllerChange() {
  if (!releaseControllerSeenAtBoot) {
    releaseControllerSeenAtBoot = true;
    return;
  }
  releaseControllerSeenAtBoot = true;
  if (releaseReloadPending) return;
  if (!releaseCountdownTimer) {
    startReleaseCountdown();
    return;
  }
  triggerReleaseReload();
}

function triggerReleaseReload() {
  if (releaseReloadPending) return;
  releaseReloadPending = true;
  if (releaseCountdownTimer) {
    clearInterval(releaseCountdownTimer);
    releaseCountdownTimer = null;
  }
  renderReleaseBanner(true);
  setTimeout(() => location.reload(), 250);
}

function guardPasscode() {
  if (!APP_CONFIG.passcode) return;
  const saved = localStorage.getItem("shopping_list_passcode_ok");
  if (saved === APP_CONFIG.passcode) return;

  const code = prompt("Enter household passcode");
  if (code !== APP_CONFIG.passcode) {
    alert("Incorrect passcode");
    location.reload();
    return;
  }
  localStorage.setItem("shopping_list_passcode_ok", APP_CONFIG.passcode);
}

// otherShop adds to the list that is not currently shown (small from big, big from small).
async function onAddItemSubmit(e, otherShop = false) {
  e.preventDefault();
  const toSmall = otherShop ? !isSmallShop() : isSmallShop();
  const rawName = normalizeItemName(el.itemName.value);
  const name = autoCorrectItemName(rawName);
  if (!name) return;
  if (isActiveDuplicateName(name)) {
    if (promoteDuplicate(canonicalNameKey(name), toSmall)) {
      el.addForm.reset();
      hideSuggestions();
      setAddCardCollapsed(true);
      render();
      syncNow();
      showInfoToast(`Added ${name} to the ${toSmall ? "small" : "big"} shop`);
      return;
    }
    showDuplicateToast(name);
    return;
  }

  const item = {
    id: crypto.randomUUID(),
    household_id: APP_CONFIG.householdId,
    name,
    section: el.sectionSelect.value,
    quantity_text: el.itemQty.value.trim(),
    checked: false,
    deleted_at: null,
    updated_at: new Date().toISOString(),
    updated_by: currentUserId
  };
  if (toSmall) item.small_shop = true;

  stampAdded(item);
  state.items.push(item);
  captureUndo("add", { id: item.id, name: item.name });
  render();
  if (otherShop) showInfoToast(`Added ${name} to the ${toSmall ? "small" : "big"} shop`);
  enqueue("upsert", item).catch(() => {});
  upsertSuggestion(name, item.section).catch(() => {});

  el.addForm.reset();
  hideSuggestions();
  setAddCardCollapsed(true);
  syncNow();
}

function render() {
  const grouped = new Map(SECTIONS.map((s) => [s, []]));
  let hiddenCount = 0;
  for (const item of state.items) {
    if (item.checked || item.deleted_at) continue;
    if (isHiddenByShopMode(item)) {
      hiddenCount += 1;
      continue;
    }
    grouped.get(getEffectiveSection(item))?.push(item);
  }
  renderShopModeBanner(hiddenCount);

  el.sectionsContainer.innerHTML = "";
  for (const section of SECTIONS) {
    const items = grouped.get(section);
    if (!items?.length) continue;

    const card = document.createElement("section");
    card.className = "card";
    card.innerHTML = `<h3 class="section-title">${section}</h3>`;
    for (const item of items) card.appendChild(itemRow(item));
    el.sectionsContainer.appendChild(card);
  }

  if (!el.sectionsContainer.children.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.innerHTML = isSmallShop() && hiddenCount
      ? `
      <div class="empty-state-emoji">🐳🛒</div>
      <p>Nothing on the small shop yet. Your big shop items are safe and sound, just hidden.</p>
    `
      : `
      <div class="empty-state-emoji">🐳🛒</div>
      <p>Manatee mode: chill and empty. Add something whenever you're ready.</p>
    `;
    el.sectionsContainer.appendChild(empty);
  }

  renderSyncBar();
}

// Records when and by whom an item was put on the list (shown in the item's ... menu).
function stampAdded(item) {
  item.added_at = new Date().toISOString();
  item.added_by = currentUserName || null;
}

// e.g. "Added by Ben on Tuesday 13th November 8pm"
function describeAdded(item) {
  if (!item.added_at) return "Added date not recorded";
  const d = new Date(item.added_at);
  const day = d.getDate();
  const suffix = day % 100 >= 11 && day % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[day % 10] || "th");
  const hour = d.getHours() % 12 || 12;
  const minutes = d.getMinutes();
  const time = `${hour}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}${d.getHours() < 12 ? "am" : "pm"}`;
  const date = `${d.toLocaleDateString("en-GB", { weekday: "long" })} ${day}${suffix} ${d.toLocaleDateString("en-GB", { month: "long" })}`;
  return `Added ${item.added_by ? `by ${item.added_by} ` : ""}on ${date} ${time}`;
}

function isSmallShop() {
  return state.shopMode === "small";
}

function isHiddenByShopMode(item) {
  return isSmallShop() ? !item.small_shop : Boolean(item.small_shop);
}

// Items created during a small shop are flagged so they stay visible in that mode.
function stampShopMode(item) {
  if (isSmallShop()) item.small_shop = true;
}

// Adding something already on the other (hidden) list brings it into view
// rather than reporting a duplicate the user cannot see.
function promoteDuplicate(key, toSmall = isSmallShop()) {
  const hidden = state.items.find(
    (i) => !i.deleted_at && !i.checked && Boolean(i.small_shop) !== toSmall && canonicalNameKey(i.name) === key
  );
  if (!hidden) return false;
  hidden.small_shop = toSmall;
  hidden.updated_at = new Date().toISOString();
  hidden.updated_by = currentUserId;
  enqueue("upsert", hidden).catch(() => {});
  return true;
}

function renderShopModeBanner(hiddenCount) {
  const small = isSmallShop();
  el.shopModeBtn.textContent = small ? "Switch to Big Shop" : "Switch to Small Shop";
  el.addOtherShopBtn.textContent = small ? "＋B" : "＋S";
  el.addOtherShopBtn.title = small ? "Add to big shop" : "Add to small shop";
  el.addOtherShopBtn.setAttribute("aria-label", el.addOtherShopBtn.title);
  // Nothing to set aside when the big list is empty; always allow leaving small shop.
  const hasActiveItems = state.items.some((i) => !i.deleted_at && !i.checked);
  el.shopModeBtn.hidden = !small && !hasActiveItems;
  // In big shop mode only surface the banner when small-shop-only items are tucked away.
  el.shopModeBanner.hidden = !small && !hiddenCount;
  if (el.shopModeBanner.hidden) return;
  const plural = hiddenCount === 1 ? "" : "s";
  el.shopModeText.textContent = small
    ? (hiddenCount ? `Small shop · ${hiddenCount} hidden` : "Small shop")
    : `${hiddenCount} small shop item${plural} hidden`;
  el.shopModeSwitchBtn.textContent = small ? "Big shop" : "Small shop";
}

// Items added during a small shop always stay on the small list; the item menu
// can move them to the big shop individually.
async function setShopMode(mode) {
  if (state.shopMode === mode) return;
  await applyShopMode(mode);
}

async function applyShopMode(mode) {
  const nowIso = new Date().toISOString();
  state.shopMode = mode;
  state.shopModeUpdatedAt = nowIso;
  await enqueue(
    "upsert",
    { id: APP_CONFIG.householdId, household_id: APP_CONFIG.householdId, shop_mode: mode, updated_at: nowIso, updated_by: currentUserId },
    "list_settings"
  );
  render();
  syncNow();
}

async function syncSettingsFromRemote() {
  const { data, error } = await apiSelect("list_settings", {
    columns: "*",
    eq: { id: APP_CONFIG.householdId }
  });
  // Missing table / no row yet: stay on the local value rather than failing sync.
  if (error || !data?.length) return;
  if (state.pending.some((op) => op.table === "list_settings")) return;
  const remote = data[0];
  const remoteTs = Date.parse(remote.updated_at || 0) || 0;
  const localTs = Date.parse(state.shopModeUpdatedAt || 0) || 0;
  if (remoteTs <= localTs || (remote.shop_mode !== "small" && remote.shop_mode !== "big")) return;
  state.shopMode = remote.shop_mode;
  state.shopModeUpdatedAt = remote.updated_at;
  await persistLocal();
}

function itemRow(item) {
  const row = document.createElement("div");
  row.className = "item-row";
  row.innerHTML = `
    <button class="item-main-btn" type="button" aria-label="Check ${escapeHtml(item.name)}">
      <span class="item-check-icon">✓</span>
      <span class="item-name">
        <span class="item-status-icons"></span>
        <span class="item-name-text"></span>
      </span>
      <span class="item-qty"></span>
    </button>
    <div class="item-menu-wrap">
      <button class="item-menu-btn" type="button" aria-label="Item actions">...</button>
      <div class="item-menu" hidden>
        <div class="item-menu-field">
          <label>Qty</label>
          <input class="item-menu-qty" type="text" placeholder="e.g. 2, 500g" />
        </div>
        <div class="item-menu-field">
          <label>Section</label>
          <select class="item-menu-section"></select>
        </div>
        <button class="item-menu-fav-btn db-icon-btn db-fav-btn item-menu-action-btn" type="button"></button>
        <button class="item-menu-rename-btn db-icon-btn item-menu-action-btn" type="button">
          <span class="action-icon">✎</span><span class="action-label">Rename item</span>
        </button>
        <button class="item-menu-shop-btn db-icon-btn item-menu-action-btn" type="button"></button>
        <div class="item-menu-added-info"></div>
      </div>
    </div>
  `;

  row.querySelector(".item-status-icons").textContent = getItemStatusPrefix(item);
  row.querySelector(".item-name-text").textContent = item.name;
  row.querySelector(".item-qty").textContent = item.quantity_text || "";

  const mainBtn = row.querySelector(".item-main-btn");
  mainBtn.addEventListener("pointerup", (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    markItemCheckedImmediately(item.id);
  });
  mainBtn.addEventListener("click", () => {
    markItemCheckedImmediately(item.id);
  });

  const menuWrap = row.querySelector(".item-menu-wrap");
  const menuBtn = row.querySelector(".item-menu-btn");
  const menu = row.querySelector(".item-menu");
  const favBtn = row.querySelector(".item-menu-fav-btn");

  const menuQty = row.querySelector(".item-menu-qty");
  menuQty.value = item.quantity_text || "";
  menuQty.addEventListener("change", async (ev) => {
    ev.stopPropagation();
    item.quantity_text = menuQty.value.trim();
    item.updated_at = new Date().toISOString();
    item.updated_by = currentUserId;
    row.querySelector(".item-qty").textContent = item.quantity_text;
    await enqueue("upsert", item);
    syncNow();
  });
  menuQty.addEventListener("click", (ev) => ev.stopPropagation());

  const menuSection = row.querySelector(".item-menu-section");
  menuSection.innerHTML = SECTIONS.map((s) => `<option value="${s}">${s}</option>`).join("");
  menuSection.value = getEffectiveSection(item);
  menuSection.addEventListener("change", async (ev) => {
    ev.stopPropagation();
    await updateEntrySection(item.name, menuSection.value);
    menu.hidden = true;
    render();
    syncNow();
  });
  menuSection.addEventListener("click", (ev) => ev.stopPropagation());

  const refreshMenuLabels = () => {
    const favActive = isFavouriteItem(item);
    favBtn.innerHTML = `<span class="action-icon">${favActive ? "★" : "☆"}</span><span class="action-label">${favActive ? "Remove favourite" : "Mark favourite"}</span>`;
    favBtn.title = favActive ? "Remove favourite" : "Mark favourite";
    favBtn.setAttribute("aria-label", favBtn.title);
  };
  refreshMenuLabels();

  menuBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const isOpen = !menu.hidden;
    document.querySelectorAll(".item-menu").forEach((m) => { m.hidden = true; });
    menu.hidden = isOpen;
  });

  favBtn.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    const prevFavourite = isFavouriteItem(item);
    const actionMessage = prevFavourite ? "Removed favourite" : "Marked favourite";
    captureUndo("item-meta", {
      name: item.name,
      section: getEffectiveSection(item),
      favourite: prevFavourite,
      action_message: actionMessage
    });
    await setFavourite(item.name, !prevFavourite, getEffectiveSection(item));
    refreshMenuLabels();
    render();
    menu.hidden = true;
  });

  row.querySelector(".item-menu-added-info").textContent = describeAdded(item);

  // Renames the item everywhere (list entries and the autocomplete/database entry), as in Item Database.
  row.querySelector(".item-menu-rename-btn").addEventListener("click", async (ev) => {
    ev.stopPropagation();
    menu.hidden = true;
    const input = window.prompt(`Rename "${item.name}" to:`, item.name);
    if (input === null) return;
    const nextName = normalizeItemName(input);
    if (!nextName) {
      showInfoToast("Enter a valid item name");
      return;
    }
    const nextKey = canonicalNameKey(nextName);
    if (nextKey === canonicalNameKey(item.name)) {
      showInfoToast("Name is unchanged");
      return;
    }
    if (state.items.some((i) => i !== item && !i.deleted_at && !i.checked && canonicalNameKey(i.name) === nextKey)) {
      showInfoToast(`${nextName} is already on your list`);
      return;
    }
    await renameDatabaseEntry(item.name, nextName);
    render();
    syncNow();
    showInfoToast(`Renamed to ${nextName}`);
  });

  // Sends the item to the other list (small <-> big); it leaves the current view.
  const shopBtn = row.querySelector(".item-menu-shop-btn");
  const toSmall = !isSmallShop();
  const shopLabel = toSmall ? "Move to small shop" : "Move to big shop";
  shopBtn.innerHTML = `<span class="action-icon">⇄</span><span class="action-label">${shopLabel}</span>`;
  shopBtn.title = shopLabel;
  shopBtn.setAttribute("aria-label", shopLabel);
  shopBtn.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    item.small_shop = toSmall;
    item.updated_at = new Date().toISOString();
    item.updated_by = currentUserId;
    menu.hidden = true;
    render();
    showInfoToast(`Moved ${item.name} to the ${toSmall ? "small" : "big"} shop`);
    await enqueue("upsert", item);
    syncNow();
  });

  menuWrap.addEventListener("click", (ev) => ev.stopPropagation());
  document.addEventListener("click", () => { menu.hidden = true; });

  return row;
}

function markItemCheckedImmediately(itemId) {
  const now = Date.now();
  const lastActionAt = recentCheckActionByItemId.get(itemId) || 0;
  if (now - lastActionAt < CHECK_ACTION_DEDUPE_MS) return;
  recentCheckActionByItemId.set(itemId, now);

  const target = state.items.find((i) => i.id === itemId);
  if (!target || target.checked || target.deleted_at) return;

  const prev = { ...target };
  target.checked = true;
  target.updated_at = new Date().toISOString();
  target.updated_by = currentUserId;
  captureUndo("check", prev);
  render();
  enqueue("upsert", target).catch(() => {});
  syncNow();
}

function renderCheckedModal() {
  const checkedItems = state.items.filter((i) => i.checked && !i.deleted_at);
  const byKey = new Map();

  for (const s of state.suggestions) {
    const key = canonicalNameKey(s.name);
    if (!key) continue;
    if (!byKey.has(key)) {
      byKey.set(key, {
        name: s.name,
        section: s.section || "",
        favourite: Boolean(s.favourite),
        big_shop: Boolean(s.big_shop),
        checkedItem: null
      });
    } else {
      if (s.favourite) byKey.get(key).favourite = true;
      if (s.big_shop) byKey.get(key).big_shop = true;
    }
  }

  for (const item of checkedItems) {
    const key = canonicalNameKey(item.name);
    if (!key) continue;
    if (!byKey.has(key)) {
      byKey.set(key, {
        name: item.name,
        section: item.section || "",
        favourite: false,
        big_shop: false,
        checkedItem: item
      });
    } else {
      byKey.get(key).checkedItem = item;
    }
  }

  if (el.checkedFilterInput) {
    el.checkedFilterInput.value = state.dbFilterQuery;
  }

  const filterQuery = state.dbFilterQuery.trim().toLowerCase();
  const entries = [...byKey.values()]
    .filter((entry) => !filterQuery || entry.name.toLowerCase().includes(filterQuery))
    .sort((a, b) => a.name.localeCompare(b.name));
  el.checkedList.innerHTML = "";

  if (!entries.length) {
    const emptyLi = document.createElement("li");
    emptyLi.className = "item-row db-empty-row";
    emptyLi.textContent = "No items match your filter.";
    el.checkedList.appendChild(emptyLi);
    return;
  }

  for (const entry of entries) {
    const isExpanded = false;
    const li = document.createElement("li");
    li.className = "item-row";
    li.innerHTML = `
      <div class="db-row-card">
        <button class="db-row-toggle" type="button" aria-expanded="${isExpanded ? "true" : "false"}">
          <span class="item-name"></span>
          <span class="db-row-chevron">${isExpanded ? "▾" : "▸"}</span>
        </button>
        <div class="db-row-details"${isExpanded ? "" : " hidden"}>
          <div class="db-section-row">
            <label>Section</label>
            <select class="db-section-select"></select>
          </div>
          <div class="db-actions"></div>
        </div>
      </div>
    `;

    li.querySelector(".item-name").textContent = entry.name;
    const toggleBtn = li.querySelector(".db-row-toggle");
    const details = li.querySelector(".db-row-details");
    const chevron = li.querySelector(".db-row-chevron");
    toggleBtn.addEventListener("click", () => {
      const currentlyExpanded = !details.hidden;
      details.hidden = currentlyExpanded;
      toggleBtn.setAttribute("aria-expanded", currentlyExpanded ? "false" : "true");
      chevron.textContent = currentlyExpanded ? "▸" : "▾";
    });

    const sectionSelect = li.querySelector(".db-section-select");
    sectionSelect.innerHTML = SECTIONS.map((s) => `<option value="${s}">${s}</option>`).join("");
    sectionSelect.value = normalizeSection(entry.section) || SECTIONS[0];

    sectionSelect.addEventListener("change", async () => {
      await updateEntrySection(entry.name, sectionSelect.value);
      renderCheckedModal();
      render();
      syncNow();
    });

    const actions = li.querySelector(".db-actions");

    const favBtn = document.createElement("button");
    favBtn.type = "button";
    favBtn.className = "db-icon-btn db-fav-btn";
    favBtn.textContent = entry.favourite ? "★" : "☆";
    favBtn.title = entry.favourite ? "Unfavourite item" : "Favourite item";
    favBtn.setAttribute("aria-label", favBtn.title);
    favBtn.addEventListener("click", async () => {
      await setFavourite(entry.name, !entry.favourite, entry.section);
      renderCheckedModal();
    });
    actions.appendChild(favBtn);

    const renameBtn = document.createElement("button");
    renameBtn.type = "button";
    renameBtn.className = "db-icon-btn db-edit-btn";
    renameBtn.textContent = "✎";
    renameBtn.title = "Rename item";
    renameBtn.setAttribute("aria-label", "Rename item");
    renameBtn.addEventListener("click", async () => {
      const nextNameInput = window.prompt(`Rename "${entry.name}" to:`, entry.name);
      if (nextNameInput === null) return;
      const nextName = normalizeItemName(nextNameInput);
      if (!nextName) {
        showDbFeedback("Enter a valid item name");
        return;
      }
      if (canonicalNameKey(nextName) === canonicalNameKey(entry.name)) {
        showDbFeedback("Name is unchanged");
        return;
      }

      await renameDatabaseEntry(entry.name, nextName);
      renderCheckedModal();
      render();
      syncNow();
      showDbFeedback(`Renamed to ${nextName}`);
    });
    actions.appendChild(renameBtn);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "db-icon-btn db-delete-btn";
    delBtn.textContent = "🗑";
    delBtn.title = "Delete item";
    delBtn.setAttribute("aria-label", "Delete item");
    delBtn.addEventListener("click", async () => {
      const confirmed = window.confirm(`Delete "${entry.name}" from Item Database? This removes it from autocomplete.`);
      if (!confirmed) return;
      await deleteDatabaseEntry(entry.name);
      renderCheckedModal();
      render();
      syncNow();
    });
    actions.appendChild(delBtn);

    el.checkedList.appendChild(li);
  }
}

function closeCheckedModal() {
  el.checkedModal.classList.remove("is-open");
  el.appShell.classList.remove("modal-focus");
  el.showCheckedBtn.textContent = "Show Item Database";
}

function setAddMode(mode) {
  state.addMode = mode === "meal" ? "meal" : "item";
  const itemMode = state.addMode === "item";
  el.addModeItemBtn.classList.toggle("is-active", itemMode);
  el.addModeMealBtn.classList.toggle("is-active", !itemMode);
  el.addItemPane.hidden = !itemMode;
  el.addMealPane.hidden = itemMode;
  if (!itemMode) {
    state.selectedAddMealId = null;
    renderAddMealList();
  }
}

function renderAddMealList() {
  const meals = [...state.meals].sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  if (state.selectedAddMealId && !meals.some((meal) => meal.id === state.selectedAddMealId)) {
    state.selectedAddMealId = null;
  }

  el.addMealList.innerHTML = "";
  if (!meals.length) {
    const li = document.createElement("li");
    li.className = "meal-list-empty";
    li.textContent = "No meals yet. Create one in Manage Meals.";
    el.addMealList.appendChild(li);
    updateAddMealSubmitButton();
    return;
  }

  for (const meal of meals) {
    const li = document.createElement("li");
    li.className = "meal-list-item";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "meal-list-btn";
    if (state.selectedAddMealId === meal.id) btn.classList.add("is-active");
    btn.setAttribute("aria-pressed", state.selectedAddMealId === meal.id ? "true" : "false");
    btn.textContent = meal.name;
    btn.addEventListener("click", () => {
      state.selectedAddMealId = meal.id;
      renderAddMealList();
    });

    li.appendChild(btn);
    el.addMealList.appendChild(li);
  }

  updateAddMealSubmitButton();
}

function updateAddMealSubmitButton() {
  const selectedMeal = state.meals.find((m) => m.id === state.selectedAddMealId);
  el.addSelectedMealBtn.disabled = !selectedMeal;
  el.addSelectedMealBtn.textContent = selectedMeal
    ? `Add Items for ${selectedMeal.name} to List`
    : "Add meal items to list";
}

function openMealEditor() {
  el.mealEditorModal.classList.add("is-open");
  el.appShell.classList.add("modal-focus");
  state.mealDraftItems = [];
  el.mealNameInput.value = "";
  el.mealItemEntry.value = "";
  el.mealItemSection.value = SECTIONS[0];
  hideMealItemSuggestions();
  renderMealEditorList();
  renderMealDraftItems();
  closeAddMealPopup();
  closeMealEditPopup();
}

function closeMealEditor() {
  el.mealEditorModal.classList.remove("is-open");
  el.appShell.classList.remove("modal-focus");
  closeAddMealPopup();
}

function openAddMealPopup() {
  state.mealDraftItems = [];
  el.mealNameInput.value = "";
  el.mealItemEntry.value = "";
  el.mealItemSection.value = SECTIONS[0];
  hideMealItemSuggestions();
  renderMealDraftItems();
  el.addMealPopup.hidden = false;
  requestAnimationFrame(() => el.mealNameInput.focus());
}

function closeAddMealPopup() {
  state.mealDraftItems = [];
  hideMealItemSuggestions();
  el.addMealPopup.hidden = true;
}

function renderMealEditorList() {
  const meals = [...state.meals].sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  el.mealEditorList.innerHTML = "";
  if (!meals.length) {
    const li = document.createElement("li");
    li.className = "item-row";
    li.textContent = "No meals yet.";
    el.mealEditorList.appendChild(li);
    return;
  }

  for (const meal of meals) {
    const li = document.createElement("li");
    li.className = "item-row";
    li.innerHTML = `
      <div>
        <span class="item-name">${escapeHtml(meal.name)}</span>
      </div>
      <button class="icon-btn" type="button">Edit</button>
    `;
    const editBtn = li.querySelector("button");
    editBtn.addEventListener("click", () => openMealEditPopup(meal.id));
    el.mealEditorList.appendChild(li);
  }
}

function openMealEditPopup(mealId) {
  state.editingMealId = mealId;
  const meal = state.meals.find((m) => m.id === mealId);
  if (!meal) return;
  el.mealEditNameInput.value = meal.name || "";
  state.mealEditDraftItems = state.mealItems
    .filter((x) => x.meal_id === mealId)
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
    .map((x) => ({
      name: x.name,
      section: normalizeSection(x.section) || guessSection((x.name || "").toLowerCase()) || SECTIONS[0]
    }));
  renderMealEditDraftItems();
  el.mealEditItemEntry.value = "";
  el.mealEditItemSection.value = SECTIONS[0];
  hideMealEditItemSuggestions();
  el.mealEditPopup.hidden = false;
}

function closeMealEditPopup() {
  state.editingMealId = null;
  state.mealEditDraftItems = [];
  el.mealEditPopup.hidden = true;
}

function getMealBuilderElements(mode) {
  if (mode === "edit") {
    return {
      entryEl: el.mealEditItemEntry,
      optionsEl: el.mealEditItemOptions,
      sectionEl: el.mealEditItemSection,
      listEl: el.mealEditDraftList
    };
  }
  return {
    entryEl: el.mealItemEntry,
    optionsEl: el.mealItemOptions,
    sectionEl: el.mealItemSection,
    listEl: el.mealDraftList
  };
}

function getMealDraftItemsForMode(mode) {
  return mode === "edit" ? state.mealEditDraftItems : state.mealDraftItems;
}

function getMealSuggestionActiveIndex(mode) {
  return mode === "edit" ? mealEditSuggestionActiveIndex : mealSuggestionActiveIndex;
}

function setMealSuggestionActiveIndex(mode, value) {
  if (mode === "edit") mealEditSuggestionActiveIndex = value;
  else mealSuggestionActiveIndex = value;
}

function renderMealDraftItemsFor(mode) {
  const { listEl } = getMealBuilderElements(mode);
  const draftItems = getMealDraftItemsForMode(mode);
  listEl.innerHTML = "";
  if (!draftItems.length) {
    const li = document.createElement("li");
    li.className = "item-row";
    li.textContent = "No items yet. Add one above.";
    listEl.appendChild(li);
    return;
  }

  for (let i = 0; i < draftItems.length; i += 1) {
    const draft = draftItems[i];
    const li = document.createElement("li");
    li.className = "item-row";
    li.innerHTML = `
      <div>
        <span class="item-name">${escapeHtml(draft.name)}</span>
        <div class="item-qty">${escapeHtml(draft.section || "")}</div>
      </div>
      <button class="db-icon-btn db-delete-btn" type="button" aria-label="Remove meal item">🗑</button>
    `;
    li.querySelector("button").addEventListener("click", () => {
      draftItems.splice(i, 1);
      renderMealDraftItemsFor(mode);
    });
    listEl.appendChild(li);
  }
}

function addMealDraftItemFromInputFor(mode) {
  const { entryEl, sectionEl } = getMealBuilderElements(mode);
  const draftItems = getMealDraftItemsForMode(mode);
  const name = normalizeItemName(entryEl.value);
  if (!name) return;
  const key = canonicalNameKey(name);
  if (!key) return;
  if (draftItems.some((x) => canonicalNameKey(x.name) === key)) {
    showInfoToast(`${name} already in meal`);
    return;
  }

  const section = normalizeSection(sectionEl.value)
    || normalizeSection(state.suggestions.find((s) => canonicalNameKey(s.name) === key)?.section)
    || guessSection(name.toLowerCase())
    || SECTIONS[0];
  draftItems.push({ name, section });
  renderMealDraftItemsFor(mode);
  entryEl.value = "";
  sectionEl.value = section;
  hideMealItemSuggestionsFor(mode);
  entryEl.focus();
}

function renderMealItemSuggestionsFor(mode) {
  const { entryEl, optionsEl, sectionEl } = getMealBuilderElements(mode);
  const q = entryEl.value.trim().toLowerCase();
  if (q.length < 2) return hideMealItemSuggestionsFor(mode);

  const byKey = new Map();
  for (const s of state.suggestionIndex) {
    const key = canonicalNameKey(s.name);
    if (!key || byKey.has(key)) continue;
    byKey.set(key, s.name);
  }
  const matches = [...byKey.values()].filter((name) => name.toLowerCase().includes(q)).slice(0, 8);
  if (!matches.length) return hideMealItemSuggestionsFor(mode);

  setMealSuggestionActiveIndex(mode, -1);
  optionsEl.innerHTML = matches
    .map((name) => `<button class="item-option-btn" type="button" data-value="${escapeHtml(name)}"><span>${escapeHtml(name)}</span></button>`)
    .join("");
  optionsEl.hidden = false;
  for (const btn of optionsEl.querySelectorAll(".item-option-btn")) {
    btn.addEventListener("click", () => {
      const value = btn.getAttribute("data-value") || "";
      entryEl.value = value;
      const key = canonicalNameKey(value);
      const section = normalizeSection(state.suggestions.find((s) => canonicalNameKey(s.name) === key)?.section)
        || guessSection(value.toLowerCase())
        || SECTIONS[0];
      sectionEl.value = section;
      hideMealItemSuggestionsFor(mode);
      entryEl.focus();
    });
  }
  syncMealSuggestionActiveStateFor(mode);
}

function hideMealItemSuggestionsFor(mode) {
  const { optionsEl } = getMealBuilderElements(mode);
  setMealSuggestionActiveIndex(mode, -1);
  optionsEl.innerHTML = "";
  optionsEl.hidden = true;
}

function onMealSuggestionKeyDownFor(mode, ev) {
  const { optionsEl } = getMealBuilderElements(mode);
  if (optionsEl.hidden) {
    if (ev.key === "Enter") {
      ev.preventDefault();
      addMealDraftItemFromInputFor(mode);
    }
    return;
  }

  const options = [...optionsEl.querySelectorAll(".item-option-btn")];
  if (!options.length) return;

  if (ev.key === "ArrowDown") {
    ev.preventDefault();
    setMealSuggestionActiveIndex(mode, Math.min(options.length - 1, getMealSuggestionActiveIndex(mode) + 1));
    syncMealSuggestionActiveStateFor(mode);
    return;
  }

  if (ev.key === "ArrowUp") {
    ev.preventDefault();
    setMealSuggestionActiveIndex(mode, Math.max(0, getMealSuggestionActiveIndex(mode) - 1));
    syncMealSuggestionActiveStateFor(mode);
    return;
  }

  if (ev.key === "Enter") {
    ev.preventDefault();
    const idx = getMealSuggestionActiveIndex(mode);
    if (idx >= 0 && options[idx]) {
      options[idx].click();
      return;
    }
    addMealDraftItemFromInputFor(mode);
    return;
  }

  if (ev.key === "Escape") {
    ev.preventDefault();
    hideMealItemSuggestionsFor(mode);
  }
}

function syncMealSuggestionActiveStateFor(mode) {
  const { optionsEl } = getMealBuilderElements(mode);
  const options = [...optionsEl.querySelectorAll(".item-option-btn")];
  if (!options.length) return;
  const idx = getMealSuggestionActiveIndex(mode);
  options.forEach((btn, i) => btn.classList.toggle("is-active", i === idx));
  const active = options[idx];
  if (active) active.scrollIntoView({ block: "nearest" });
}

function renderMealEditDraftItems() { renderMealDraftItemsFor("edit"); }
function addMealEditDraftItemFromInput() { addMealDraftItemFromInputFor("edit"); }
function renderMealEditItemSuggestions() { renderMealItemSuggestionsFor("edit"); }
function hideMealEditItemSuggestions() { hideMealItemSuggestionsFor("edit"); }
function onMealEditSuggestionKeyDown(ev) { onMealSuggestionKeyDownFor("edit", ev); }

function renderMealDraftItems() { renderMealDraftItemsFor("add"); }
function addMealDraftItemFromInput() { addMealDraftItemFromInputFor("add"); }
function renderMealItemSuggestions() { renderMealItemSuggestionsFor("add"); }
function hideMealItemSuggestions() { hideMealItemSuggestionsFor("add"); }
function onMealSuggestionKeyDown(ev) { onMealSuggestionKeyDownFor("add", ev); }

async function saveNewMealFromEditor() {
  const name = normalizeItemName(el.mealNameInput.value);
  if (!name) {
    showInfoToast("Enter a meal name");
    return;
  }

  if (!state.mealDraftItems.length) {
    showInfoToast("Add at least one meal item");
    return;
  }

  const existing = state.meals.find((m) => canonicalNameKey(m.name) === canonicalNameKey(name));
  if (existing) {
    showInfoToast("A meal with that name already exists");
    return;
  }

  const meal = {
    id: crypto.randomUUID(),
    household_id: APP_CONFIG.householdId,
    name,
    updated_at: new Date().toISOString()
  };
  state.meals.push(meal);

  const dedupedDraftItems = [];
  const seenDraftKeys = new Set();
  for (const draftItem of state.mealDraftItems) {
    const key = canonicalNameKey(draftItem.name);
    if (!key || seenDraftKeys.has(key)) continue;
    seenDraftKeys.add(key);
    dedupedDraftItems.push(draftItem);
  }

  const newMealItems = dedupedDraftItems.map((draftItem, idx) => {
    const itemName = normalizeItemName(draftItem.name);
    const existingItem = state.mealItems.find((x) => x.meal_id === meal.id && canonicalNameKey(x.name) === canonicalNameKey(itemName));
    return {
      id: existingItem?.id || crypto.randomUUID(),
      meal_id: meal.id,
      household_id: APP_CONFIG.householdId,
      name: itemName,
      section: normalizeSection(draftItem.section)
        || state.suggestions.find((s) => canonicalNameKey(s.name) === canonicalNameKey(itemName))?.section
        || "",
      sort_order: idx,
      updated_at: new Date().toISOString()
    };
  });

  await replaceMealItems(meal.id, newMealItems);
  await enqueue("upsert", meal, "meals");
  await persistLocal();
  renderMealEditorList();
  renderAddMealList();
  state.mealDraftItems = [];
  el.mealNameInput.value = "";
  renderMealDraftItems();
  closeAddMealPopup();
  showInfoToast("Meal saved");
  syncNow();
}

async function saveEditedMeal() {
  const meal = state.meals.find((m) => m.id === state.editingMealId);
  if (!meal) return;
  const nextName = normalizeItemName(el.mealEditNameInput.value);
  if (!nextName) {
    showInfoToast("Enter a meal name");
    return;
  }
  const lines = state.mealEditDraftItems
    .map((x) => normalizeItemName(x.name))
    .filter(Boolean);
  if (!lines.length) {
    showInfoToast("Add at least one meal item");
    return;
  }
  const dupName = state.meals.find((m) => m.id !== meal.id && canonicalNameKey(m.name) === canonicalNameKey(nextName));
  if (dupName) {
    showInfoToast("A meal with that name already exists");
    return;
  }

  meal.name = nextName;
  meal.updated_at = new Date().toISOString();
  const seenLineKeys = new Set();
  const uniqueLines = lines.filter((x) => {
    const key = canonicalNameKey(x);
    if (!key || seenLineKeys.has(key)) return false;
    seenLineKeys.add(key);
    return true;
  });
  const newMealItems = uniqueLines.map((itemName, idx) => ({
    id: state.mealItems.find((x) => x.meal_id === meal.id && canonicalNameKey(x.name) === canonicalNameKey(itemName))?.id || crypto.randomUUID(),
    meal_id: meal.id,
    household_id: APP_CONFIG.householdId,
    name: itemName,
    section: normalizeSection(state.mealEditDraftItems.find((x) => canonicalNameKey(x.name) === canonicalNameKey(itemName))?.section || "")
      || normalizeSection(state.suggestions.find((s) => canonicalNameKey(s.name) === canonicalNameKey(itemName))?.section || "")
      || "",
    sort_order: idx,
    updated_at: new Date().toISOString()
  }));
  await replaceMealItems(meal.id, newMealItems);
  await enqueue("upsert", meal, "meals");
  await persistLocal();
  closeMealEditPopup();
  renderMealEditorList();
  renderAddMealList();
  showInfoToast("Meal updated");
  syncNow();
}

async function deleteEditedMeal() {
  const meal = state.meals.find((m) => m.id === state.editingMealId);
  if (!meal) return;
  const ok = window.confirm(`Delete meal "${meal.name}"?`);
  if (!ok) return;

  state.meals = state.meals.filter((m) => m.id !== meal.id);
  const removedItems = state.mealItems.filter((x) => x.meal_id === meal.id);
  state.mealItems = state.mealItems.filter((x) => x.meal_id !== meal.id);
  await persistLocal();
  await apiDelete("meals", { eq: { id: meal.id } });
  for (const item of removedItems) {
    await apiDelete("meal_items", { eq: { id: item.id } });
  }
  closeMealEditPopup();
  renderMealEditorList();
  renderAddMealList();
  showInfoToast("Meal deleted");
}

async function replaceMealItems(mealId, nextItems) {
  const existing = state.mealItems.filter((x) => x.meal_id === mealId);
  state.mealItems = state.mealItems.filter((x) => x.meal_id !== mealId).concat(nextItems);
  for (const item of nextItems) {
    await enqueue("upsert", item, "meal_items");
  }
  for (const removed of existing) {
    if (nextItems.some((x) => x.id === removed.id)) continue;
    await apiDelete("meal_items", { eq: { id: removed.id } });
  }
}

async function addMealToList(mealId) {
  const meal = state.meals.find((m) => m.id === mealId);
  if (!meal) return;
  const mealItems = state.mealItems
    .filter((x) => x.meal_id === mealId)
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  const active = getActiveUncheckedNameKeys();
  let added = 0;
  let skipped = 0;
  const addedKeys = new Set();
  const duplicateKeys = new Set();

  for (const mealItem of mealItems) {
    const name = normalizeItemName(mealItem.name);
    const key = canonicalNameKey(name);
    if (!name || !key) continue;
    if (active.has(key)) {
      if (!promoteDuplicate(key)) {
        skipped += 1;
        if (!addedKeys.has(key)) duplicateKeys.add(key);
      }
      continue;
    }
    const section = normalizeSection(mealItem.section)
      || normalizeSection(state.suggestions.find((s) => canonicalNameKey(s.name) === key)?.section)
      || guessSection(name.toLowerCase())
      || SECTIONS[0];
    const item = {
      id: crypto.randomUUID(),
      household_id: APP_CONFIG.householdId,
      name,
      section,
      quantity_text: "",
      checked: false,
      deleted_at: null,
      updated_at: new Date().toISOString()
    };
    stampShopMode(item);
    stampAdded(item);
    state.items.push(item);
    active.add(key);
    addedKeys.add(key);
    added += 1;
    await enqueue("upsert", item);
    await upsertSuggestion(name, section);
  }

  render();
  setAddCardCollapsed(true);
  syncNow();
  if (duplicateKeys.size) {
    showActionToast(
      `Added ${added} from ${meal.name}. ${duplicateKeys.size} already on your list: tap to add 1 more of ${duplicateKeys.size === 1 ? "it" : "each"}.`,
      // Look the items up when tapped: a sync in the meantime can replace the list's objects.
      () => bumpQuantities(state.items.filter((i) => !i.deleted_at && !i.checked && duplicateKeys.has(canonicalNameKey(i.name)))),
      6000
    );
  } else {
    showInfoToast(`Added ${added} from ${meal.name}${skipped ? `, skipped ${skipped}` : ""}`);
  }
}

function renderSuggestions() {
  const q = el.itemName.value.trim().toLowerCase();
  applySectionGuess(q);

  if (q.length < 3) {
    lastSuggestionQuery = q;
    hideSuggestions();
    return;
  }

  if (q === lastSuggestionQuery && el.itemOptions.children.length > 0 && !el.itemOptions.hidden) return;
  lastSuggestionQuery = q;

  const activeNameKeys = getActiveUncheckedNameKeys();
  const byKey = new Map();

  for (const s of state.suggestionIndex) {
    const key = canonicalNameKey(s.name);
    if (!key || byKey.has(key)) continue;
    byKey.set(key, {
      name: s.name,
      nameLower: s.nameLower,
      use_count: s.use_count || 0,
      inList: activeNameKeys.has(key)
    });
  }

  for (const item of state.items) {
    if (item.deleted_at || item.checked) continue;
    const normalizedName = normalizeItemName(item.name);
    const key = canonicalNameKey(normalizedName);
    if (!key) continue;
    if (byKey.has(key)) continue;
    byKey.set(key, {
      name: normalizedName,
      nameLower: normalizedName.toLowerCase(),
      use_count: 0,
      inList: true
    });
  }

  const matches = [...byKey.values()]
    .filter((s) => s.nameLower.includes(q))
    .sort((a, b) => {
      const aStarts = a.nameLower.startsWith(q) ? 0 : 1;
      const bStarts = b.nameLower.startsWith(q) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      const aInList = a.inList ? 1 : 0;
      const bInList = b.inList ? 1 : 0;
      if (aInList !== bInList) return aInList - bInList;
      return b.use_count - a.use_count;
    })
    .slice(0, 5);

  if (!matches.length) {
    hideSuggestions();
    return;
  }

  el.itemOptions.innerHTML = matches
    .map((s) => {
      const secondary = s.inList ? `<span class="item-option-meta">Already on list</span>` : "";
      return `<button class="item-option-btn${s.inList ? " in-list" : ""}" type="button" data-value="${escapeHtml(s.name)}"><span>${escapeHtml(s.name)}</span>${secondary}</button>`;
    })
    .join("");
  el.itemOptions.hidden = false;
  suggestionActiveIndex = -1;

  for (const btn of el.itemOptions.querySelectorAll(".item-option-btn")) {
    btn.addEventListener("mousedown", (ev) => ev.preventDefault());
    btn.addEventListener("click", () => {
      const value = btn.getAttribute("data-value") || "";
      el.itemName.value = value;
      applySectionGuess(value.toLowerCase());
      hideSuggestions();
    });
  }
}

function scheduleSuggestionsRender() {
  if (suggestionTimer) clearTimeout(suggestionTimer);
  suggestionTimer = setTimeout(() => {
    renderSuggestions();
    suggestionTimer = null;
  }, 80);
}

function hideSuggestions() {
  el.itemOptions.innerHTML = "";
  el.itemOptions.hidden = true;
  suggestionActiveIndex = -1;
}

function onSuggestionKeyDown(e) {
  if (el.itemOptions.hidden) return;
  const options = [...el.itemOptions.querySelectorAll(".item-option-btn")];
  if (!options.length) return;

  if (e.key === "ArrowDown") {
    e.preventDefault();
    suggestionActiveIndex = (suggestionActiveIndex + 1) % options.length;
    applySuggestionHighlight(options, suggestionActiveIndex);
    return;
  }

  if (e.key === "ArrowUp") {
    e.preventDefault();
    suggestionActiveIndex = suggestionActiveIndex <= 0 ? options.length - 1 : suggestionActiveIndex - 1;
    applySuggestionHighlight(options, suggestionActiveIndex);
    return;
  }

  if (e.key === "Enter" && suggestionActiveIndex >= 0) {
    e.preventDefault();
    const btn = options[suggestionActiveIndex];
    if (btn) btn.click();
  }
}

function applySuggestionHighlight(options, index) {
  options.forEach((btn, i) => {
    const active = i === index;
    btn.classList.toggle("is-active", active);
    if (active) {
      btn.scrollIntoView({ block: "nearest" });
      const value = btn.getAttribute("data-value") || "";
      el.itemName.value = value;
      applySectionGuess(value.toLowerCase());
    }
  });
}

function renderSyncBar() {
  const pendingCount = state.pending.length;
  const offline = !state.online || (supabase && !state.supabaseReachable);

  let cls = "sync-online";
  let text = state.syncing ? "Syncing" : "Online";
  let meta = "";

  if (authNeeded) {
    cls = "sync-conflict";
    text = "Sign in to sync";
    meta = pendingCount > 0 ? `· ${pendingCount} saved here` : "";
  } else if (offline) {
    cls = "sync-offline";
    text = "Offline";
    meta = pendingCount > 0 ? `· ${pendingCount} saved here` : "· saved on this device";
  } else if (state.lastSyncError) {
    cls = "sync-conflict";
    text = "Sync warning";
    meta = pendingCount > 0 ? `· ${pendingCount} pending` : "";
  } else if (pendingCount > 0) {
    meta = `· ${pendingCount} pending`;
  } else if (state.lastSyncAt) {
    const t = new Date(state.lastSyncAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    meta = `· ${t}`;
  }

  el.syncBar.className = `sync-dot ${cls}`;
  el.syncText.textContent = text;
  el.syncMeta.textContent = meta;
}

function setAddCardCollapsed(collapsed) {
  el.addCard.classList.toggle("is-collapsed", collapsed);
  document.body.classList.toggle("add-panel-collapsed", collapsed);
  document.body.classList.toggle("add-panel-open", !collapsed);
  el.addFabBtn.textContent = collapsed ? "＋" : "－";
  el.addFabBtn.setAttribute("aria-label", collapsed ? "Show add new item panel" : "Hide add new item panel");
  el.addFabBtn.hidden = false;
  localStorage.setItem(ADD_CARD_COLLAPSED_KEY, String(collapsed));
  if (!collapsed) {
    // Focus after panel becomes visible so typing can start immediately.
    requestAnimationFrame(() => {
      if (state.addMode === "item") {
        el.itemName.focus();
      } else {
        const selectedMealBtn = el.addMealList.querySelector(".meal-list-btn.is-active");
        const firstMealBtn = el.addMealList.querySelector(".meal-list-btn");
        if (selectedMealBtn) selectedMealBtn.focus();
        else if (firstMealBtn) firstMealBtn.focus();
        else el.addSelectedMealBtn.focus();
      }
    });
  }
}

function captureUndo(type, payload) {
  state.lastAction = { type, payload, ts: Date.now() };
  el.topUndoBtn.disabled = false;
  el.topUndoBtn.textContent = buildUndoButtonLabel(type, payload);
  if (type === "check" || type === "check-all" || type === "item-meta" || type === "add") {
    showCheckToast(payload?.name, payload?.action_message);
  }
}

async function undoLastAction() {
  const { type, payload } = state.lastAction || {};
  if (!type) return;

  if (type === "add") {
    const item = state.items.find((i) => i.id === payload.id);
    if (item) {
      item.deleted_at = new Date().toISOString();
      await enqueue("upsert", item);
    }
  } else if (type === "check-all") {
    const previousItems = Array.isArray(payload?.items) ? payload.items : [];
    for (const previous of previousItems) {
      const idx = state.items.findIndex((i) => i.id === previous.id);
      if (idx < 0) continue;
      state.items[idx] = previous;
      state.items[idx].updated_at = new Date().toISOString();
      await enqueue("upsert", state.items[idx]);
    }
  } else if (type === "item-meta") {
    const name = payload?.name || "";
    const section = payload?.section || "";
    await setFavourite(name, Boolean(payload?.favourite), section);
    await setBigShop(name, Boolean(payload?.big_shop), section);
  } else {
    const idx = state.items.findIndex((i) => i.id === payload.id);
    if (idx >= 0) {
      state.items[idx] = payload;
      state.items[idx].updated_at = new Date().toISOString();
      await enqueue("upsert", state.items[idx]);
    }
  }

  state.lastAction = null;
  el.topUndoBtn.disabled = true;
  el.topUndoBtn.textContent = "Undo";
  render();
  syncNow();
}

function queueConflict(message) {
  const key = message?.key || message?.summary || String(message);
  if (!state.conflictQueue.some((c) => (c?.key || c?.summary || String(c)) === key)) {
    state.conflictQueue.push(message);
  }
  showConflictSummary();
}

function showConflictSummary() {
  if (!state.conflictQueue.length) {
    el.conflictModal.classList.remove("is-open");
    return;
  }
  const rows = state.conflictQueue.map((entry, i) => {
    if (typeof entry === "string") {
      return `<div><strong>${i + 1}. ${escapeHtml(entry)}</strong></div>`;
    }
    const detailsHtml = (entry.details || [])
      .map((line) => `<div>${escapeHtml(line)}</div>`)
      .join("");
    const actionsHtml = entry.resolvable
      ? `
        <div class="conflict-actions">
          <button class="icon-btn conflict-keep-btn" type="button" data-index="${i}">Keep on list</button>
          <button class="icon-btn conflict-remove-btn" type="button" data-index="${i}">Remove from list</button>
        </div>
      `
      : "";
    return `
      <div class="conflict-entry">
        <strong>${i + 1}. ${escapeHtml(entry.summary || "Conflict detected")}</strong>
        <details>
          <summary>Show details</summary>
          <div class="conflict-details">${detailsHtml}</div>
        </details>
        ${actionsHtml}
      </div>
    `;
  }).join("");
  el.conflictMessage.innerHTML = rows;
  el.conflictModal.classList.add("is-open");
}

async function resolveConflict(index, action) {
  const entry = state.conflictQueue[index];
  if (!entry || !entry.resolvable) return;
  const { itemId, localSnapshot, remoteSnapshot } = entry;

  // Drop any stale queued write for this item so it doesn't re-fight the
  // resolution we're about to apply on the next sync.
  state.pending = state.pending.filter(
    (op) => !(op?.payload?.id === itemId && inferPendingTable(op) === "shopping_items")
  );

  const idx = state.items.findIndex((i) => i.id === itemId);
  if (action === "keep") {
    const revived = { ...localSnapshot, deleted_at: null, updated_at: new Date().toISOString() };
    if (idx >= 0) state.items[idx] = revived;
    else state.items.push(revived);
    await enqueue("upsert", revived);
  } else if (action === "remove") {
    if (idx >= 0) state.items[idx] = { ...remoteSnapshot };
    await persistLocal();
  }

  state.conflictQueue.splice(index, 1);
  render();
  showConflictSummary();
  if (action === "keep") syncNow();
}

function acknowledgeConflict() {
  state.conflictQueue = [];
  el.conflictModal.classList.remove("is-open");
}

function showCheckToast(itemName, actionMessage = "") {
  if (checkToastTimer) clearTimeout(checkToastTimer);
  checkToastMode = "undo";
  el.checkToast.classList.remove("is-error");
  el.checkToast.style.cursor = "pointer";
  const label = itemName ? String(itemName).trim() : "item";
  if (actionMessage) {
    el.checkToastText.textContent = `${actionMessage} for ${label}. Tap to undo.`;
  } else if (state.lastAction?.type === "add") {
    el.checkToastText.textContent = `Added ${label}. Tap to undo.`;
  } else {
    el.checkToastText.textContent = `Update saved for ${label}. Tap to undo.`;
  }
  el.checkToast.hidden = false;
  checkToastTimer = setTimeout(hideCheckToast, 1500);
}

// A toast the user can tap to run an action (e.g. "tap to add 1 more").
function showActionToast(message, onTap, durationMs = 5000) {
  if (checkToastTimer) clearTimeout(checkToastTimer);
  checkToastMode = "action";
  checkToastAction = onTap;
  el.checkToast.classList.remove("is-error");
  el.checkToast.style.cursor = "pointer";
  el.checkToastText.textContent = message;
  el.checkToast.hidden = false;
  checkToastTimer = setTimeout(hideCheckToast, durationMs);
}

// Offers to raise the quantity of an item that is already on the list.
function showDuplicateToast(itemName) {
  const key = canonicalNameKey(itemName);
  showActionToast(`${itemName} is already on your list. Tap to add 1 more.`, async () => {
    const existing = state.items.find((i) => !i.deleted_at && !i.checked && canonicalNameKey(i.name) === key);
    if (!existing) return;
    await bumpQuantities([existing]);
  });
}

// Adds 1 to the quantity of each item and syncs. Plain numbers and blank (= 1) are
// incremented; free-text quantities such as "500g" are left alone.
async function bumpQuantities(items) {
  const nowIso = new Date().toISOString();
  const changed = [];
  for (const item of items) {
    const next = mergeQuantity(item.quantity_text, 1);
    if (next === (item.quantity_text || "")) continue;
    item.quantity_text = next;
    item.updated_at = nowIso;
    item.updated_by = currentUserId;
    await enqueue("upsert", item);
    changed.push(item);
  }
  render();
  syncNow();
  if (!changed.length) {
    showInfoToast(items.length === 1 ? `Couldn't add 1 to "${items[0].quantity_text}"` : "Quantities aren't plain numbers, left as they are");
  } else if (changed.length === 1) {
    showInfoToast(`${changed[0].name} × ${changed[0].quantity_text}`);
  } else {
    showInfoToast(`Added 1 more of ${changed.length} items`);
  }
}

function showInfoToast(message) {
  if (checkToastTimer) clearTimeout(checkToastTimer);
  checkToastMode = "info";
  el.checkToast.classList.remove("is-error");
  el.checkToast.style.cursor = "default";
  el.checkToastText.textContent = message;
  el.checkToast.hidden = false;
  checkToastTimer = setTimeout(hideCheckToast, 2200);
}

function hideCheckToast() {
  if (checkToastTimer) clearTimeout(checkToastTimer);
  checkToastTimer = null;
  checkToastMode = "undo";
  checkToastAction = null;
  el.checkToast.classList.remove("is-error");
  el.checkToast.style.cursor = "pointer";
  el.checkToast.hidden = true;
}

function showDbFeedback(message) {
  if (dbFeedbackTimer) clearTimeout(dbFeedbackTimer);
  el.dbFeedback.textContent = message;
  el.dbFeedback.hidden = false;
  dbFeedbackTimer = setTimeout(() => {
    el.dbFeedback.hidden = true;
    dbFeedbackTimer = null;
  }, 1800);
}

function showReleaseBanner() {
  startReleaseCountdown();
}

function renderReleaseBanner(isRestarting = false) {
  if (!el.releaseBannerText || !el.releaseRefreshBtn) return;
  if (isRestarting) {
    el.releaseBannerText.textContent = "Applying update...";
    el.releaseRefreshBtn.textContent = "Restarting";
    el.releaseRefreshBtn.disabled = true;
    return;
  }
  const seconds = Math.max(0, releaseCountdownSeconds);
  el.releaseBannerText.textContent = `New version available. Restarting in ${seconds}s`;
  el.releaseRefreshBtn.textContent = "Restart now";
  el.releaseRefreshBtn.disabled = false;
}

function actionLabel(type) {
  if (type === "add") return "add item";
  if (type === "check") return "check item";
  if (type === "check-all") return "check all";
  if (type === "uncheck") return "uncheck item";
  if (type === "delete") return "remove item";
  if (type === "item-meta") return "item options";
  return "action";
}

function buildUndoButtonLabel(type, payload) {
  const action = actionLabel(type);
  const name = (payload?.name || "").trim();
  if (name) return `Undo ${action} (${name})`;
  return `Undo ${action}`;
}

function getEffectiveSection(item) {
  const key = canonicalNameKey(item.name);
  if (!key) return normalizeSection(item.section) || SECTIONS[0];
  const suggestion = state.suggestions.find((s) => canonicalNameKey(s.name) === key);
  return normalizeSection(suggestion?.section || item.section) || SECTIONS[0];
}

function applySectionGuess(queryLower) {
  if (!queryLower) return;
  const guessed = guessSection(queryLower);
  if (guessed) el.sectionSelect.value = guessed;
}

function guessSection(queryLower) {
  const q = queryLower.trim();
  if (!q) return "";

  const exact = state.suggestions.find((s) => s.section && s.name && s.name.trim().toLowerCase() === q);
  if (exact?.section) return exact.section;

  const contains = state.suggestions.find((s) => s.section && s.name && s.name.trim().toLowerCase().includes(q));
  if (contains?.section) return contains.section;

  for (const [section, words] of Object.entries(SECTION_KEYWORDS)) {
    if (words.some((w) => q.includes(w))) return section;
  }
  return "";
}

function autoCorrectItemName(inputName) {
  const normalized = normalizeItemName(inputName);
  if (!normalized || !state.suggestionIndex.length) return normalized;

  const inputKey = canonicalNameKey(normalized);
  const exact = state.suggestionIndex.find((s) => canonicalNameKey(s.name) === inputKey);
  if (exact) return exact.name;

  let best = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const s of state.suggestionIndex) {
    const candidateKey = canonicalNameKey(s.name);
    if (!candidateKey) continue;
    const maxLen = Math.max(inputKey.length, candidateKey.length);
    if (maxLen <= 2) continue;

    const distance = levenshtein(inputKey, candidateKey);
    const ratio = distance / maxLen;
    if (ratio <= 0.22 && distance < bestDistance) {
      best = s.name;
      bestDistance = distance;
    }
  }
  return best || normalized;
}

async function initSupabase() {
  if (!APP_CONFIG.supabaseUrl || !APP_CONFIG.supabaseAnonKey) return;
  supabase = { url: APP_CONFIG.supabaseUrl, anonKey: APP_CONFIG.supabaseAnonKey };
}

let addedColumnsMissing = false;
function withoutAddedFields(table, payload) {
  if (!addedColumnsMissing || table !== "shopping_items" || Array.isArray(payload)) return payload;
  const { added_at, added_by, ...rest } = payload;
  return rest;
}

async function syncNow() {
  if (!supabase || state.syncing) return;
  // No session yet (offline start, expired login): try to restore it quietly, else wait.
  if (!accessToken && !(await trySilentReauth())) {
    renderSyncBar();
    return;
  }
  if (state.syncing) return;
  state.syncing = true;
  renderSyncBar();

  // Download first. Uploading first let an old queued edit overwrite a newer change made on
  // another device (e.g. an item checked off elsewhere came back to life).
  const { data, error } = await apiSelectAll("shopping_items", {
    columns: "*",
    eq: { household_id: APP_CONFIG.householdId },
    is: { deleted_at: "null" }
  });
  state.supabaseReachable = !error;
  if (data) {
    applyRemoteItems(data);
    await persistLocal();
  }

  let pushError = "";
  while (!error && state.pending.length) {
    const opIndex = findNextPendingIndex();
    const op = state.pending[opIndex];
    const table = inferPendingTable(op);
    op.table = table;
    let { error: upError } = await apiUpsert(table, withoutAddedFields(table, op.payload));
    if (upError && table === "shopping_items" && /added_(at|by)/.test(upError.message || "")) {
      // The added_at/added_by migration hasn't been run; sync without them until it is.
      addedColumnsMissing = true;
      ({ error: upError } = await apiUpsert(table, withoutAddedFields(table, op.payload)));
    }
    if (upError && table === "list_settings") {
      // Don't let an unmigrated settings table block item sync; the mode still
      // works locally and re-queues on the next toggle.
      state.pending.splice(opIndex, 1);
      continue;
    }
    if (upError) {
      pushError = `sync failed: ${upError.message}`;
      state.lastSyncError = pushError;
      break;
    }
    state.pending.splice(opIndex, 1);
    await persistLocal();
  }

  if (error && state.lastSyncAt) {
    state.lastSyncError = `connect failed: ${error.message}`;
  } else {
    // Keep an upload failure visible: a good download must not hide stuck local changes.
    state.lastSyncError = pushError;
  }
  if (!error) state.lastSyncAt = new Date().toISOString();

  if (!error) {
    await syncSuggestionsFromRemote();
    await syncMealsFromRemote();
    await syncSettingsFromRemote();
    if (!pushError && !state.pending.length) {
      try {
        await pruneCheckedHistory();
      } catch {
        /* housekeeping only: never let it stall syncing */
      }
    }
  }

  state.syncing = false;
  render();
}

// Folds the server's full item list into the local copy.
function applyRemoteItems(data) {
  const pendingShoppingById = buildPendingShoppingPayloadMap();
  const merged = mergeById(state.items, data, pendingShoppingById);
  detectConflicts(state.items, merged);

  // Newest edit wins, not last to arrive: a queued edit older than the server's copy is dropped
  // (the server's version was already taken above) so it can't undo a newer change.
  const remoteById = new Map(data.map((r) => [r.id, r]));
  state.pending = state.pending.filter((op) => {
    if (inferPendingTable(op) !== "shopping_items") return true;
    const remote = remoteById.get(op.payload?.id);
    if (!remote) return true;
    return (Date.parse(op.payload.updated_at || 0) || 0) >= (Date.parse(remote.updated_at || 0) || 0);
  });

  // The download is complete, so a local item the server no longer has was checked off or
  // removed elsewhere (checked rows are pruned after a week); drop it rather than keep a ghost.
  // An empty download is treated as suspect: only stale checked rows are dropped then.
  const stillPending = buildPendingShoppingPayloadMap();
  state.items = merged.filter(
    (i) => remoteById.has(i.id) || stillPending.has(i.id) || (!i.checked && data.length === 0)
  );
}

// Checked-off items are only needed briefly (long enough for every device to see the tick).
// Names are remembered for autocomplete and the item database by the suggestions table, so
// older checked rows are deleted to keep the table, and every sync, small.
const PRUNE_AFTER_DAYS = 7;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
let lastPruneAt = 0;

async function pruneCheckedHistory() {
  if (Date.now() - lastPruneAt < PRUNE_INTERVAL_MS) return;
  lastPruneAt = Date.now();

  const cutoff = Date.now() - PRUNE_AFTER_DAYS * 24 * 60 * 60 * 1000;
  const pendingIds = new Set(state.pending.map((op) => op?.payload?.id).filter(Boolean));
  const stale = state.items.filter(
    (i) => i.checked && !i.deleted_at && !pendingIds.has(i.id) && (Date.parse(i.updated_at || 0) || 0) < cutoff
  );
  if (!stale.length) return;

  // Only delete an item once its name is safely stored as a suggestion on the server.
  const { data: remoteSuggestions, error } = await apiSelectAll("suggestion_items", {
    columns: "name",
    eq: { household_id: APP_CONFIG.householdId }
  });
  if (error) return;
  const known = new Set(remoteSuggestions.map((s) => canonicalNameKey(s.name)));

  const deletable = [];
  for (const item of stale) {
    const key = canonicalNameKey(item.name);
    if (!key) continue;
    if (!known.has(key)) {
      const name = normalizeItemName(item.name);
      const local = state.suggestions.find((s) => canonicalNameKey(s.name) === key);
      const suggestion = local || {
        id: crypto.randomUUID(),
        household_id: APP_CONFIG.householdId,
        name,
        section: item.section || "",
        use_count: 1,
        last_used_at: item.updated_at || new Date().toISOString()
      };
      const { error: saveError } = await apiUpsert("suggestion_items", {
        id: suggestion.id,
        household_id: APP_CONFIG.householdId,
        name,
        section: suggestion.section || "",
        favourite: Boolean(suggestion.favourite),
        big_shop: Boolean(suggestion.big_shop),
        use_count: suggestion.use_count || 1,
        last_used_at: suggestion.last_used_at || new Date().toISOString()
      });
      if (saveError) continue;
      if (!local) state.suggestions.push(suggestion);
      known.add(key);
    }
    deletable.push(item);
  }

  const removed = new Set();
  for (let i = 0; i < deletable.length; i += 100) {
    const chunk = deletable.slice(i, i + 100);
    const { error: deleteError } = await apiDelete("shopping_items", {
      eq: { household_id: APP_CONFIG.householdId },
      inList: { id: chunk.map((x) => x.id) }
    });
    if (deleteError) break;
    for (const x of chunk) removed.add(x.id);
  }
  if (!removed.size) return;

  state.items = state.items.filter((i) => !removed.has(i.id));
  rebuildSuggestionIndex();
  await persistLocal();
}

function findNextPendingIndex() {
  if (!state.pending.length) return 0;
  // Flush parent meal rows first so meal_items FK inserts do not block queue.
  const mealsIdx = state.pending.findIndex((op) => inferPendingTable(op) === "meals");
  if (mealsIdx >= 0) return mealsIdx;
  const nonMealItemsIdx = state.pending.findIndex((op) => inferPendingTable(op) !== "meal_items");
  if (nonMealItemsIdx >= 0) return nonMealItemsIdx;
  return 0;
}

function inferPendingTable(op) {
  const payload = op?.payload || {};
  if (op?.table === "list_settings") return "list_settings";
  if (op?.table === "shopping_items" || op?.table === "suggestion_items" || op?.table === "meals" || op?.table === "meal_items") {
    // Guard against old malformed queued ops that were written to shopping_items.
    if (op.table === "shopping_items" && payload?.meal_id) return "meal_items";
    if (op.table === "shopping_items" && payload?.checked === undefined && payload?.meal_id === undefined && payload?.name && payload?.updated_at) {
      return "meals";
    }
    return op.table;
  }

  if (payload?.meal_id) return "meal_items";
  if (payload?.checked !== undefined || payload?.deleted_at !== undefined || payload?.quantity_text !== undefined) return "shopping_items";
  if (payload?.favourite !== undefined || payload?.big_shop !== undefined || payload?.use_count !== undefined) return "suggestion_items";
  if (payload?.name && payload?.household_id) return "meals";
  return "shopping_items";
}

function detectConflicts(localItems, mergedItems) {
  const localById = new Map(localItems.map((i) => [i.id, i]));
  const pendingShoppingById = buildPendingShoppingPayloadMap();

  for (const remote of mergedItems) {
    const local = localById.get(remote.id);
    if (!local) continue;
    const pendingPayload = pendingShoppingById.get(remote.id);
    if (!pendingPayload) continue;
    const rts = new Date(remote.updated_at).getTime();
    const lts = new Date(local.updated_at).getTime();
    if (rts <= lts) continue;
    // Only flag genuine write-write divergence for unsynced shopping-item writes.
    if (!hasMaterialDifference(pendingPayload, remote)) continue;

    // A remote removal racing an unsynced local edit can't be auto-resolved safely:
    // picking remote silently drops the item, picking local silently undoes someone
    // else's delete. Keep the item on the list and let the user decide instead.
    const isUnresolvableRemoval = !local.deleted_at && remote.deleted_at;
    if (isUnresolvableRemoval) {
      const idx = mergedItems.findIndex((i) => i.id === remote.id);
      if (idx >= 0) mergedItems[idx] = local;
      queueConflict({
        ...describeRemoteResolution(local, remote),
        resolvable: true,
        itemId: remote.id,
        localSnapshot: local,
        remoteSnapshot: remote
      });
    } else {
      queueConflict(describeRemoteResolution(local, remote));
    }
  }
}

function hasMaterialDifference(a, b) {
  return (
    a.name !== b.name ||
    a.section !== b.section ||
    a.quantity_text !== b.quantity_text ||
    Boolean(a.checked) !== Boolean(b.checked) ||
    Boolean(a.deleted_at) !== Boolean(b.deleted_at)
  );
}

function describeRemoteResolution(local, remote) {
  const label = remote.name || local.name || "item";
  let summary = `${label}: updated to latest version`;
  if (!local.deleted_at && remote.deleted_at) summary = `${label}: removed`;
  else if (!local.checked && remote.checked) summary = `${label}: marked checked`;
  else if (local.checked && !remote.checked) summary = `${label}: restored to active list`;
  else if (local.section !== remote.section) summary = `${label}: section updated to ${remote.section}`;
  else if (local.quantity_text !== remote.quantity_text) summary = `${label}: quantity updated to ${remote.quantity_text || "none"}`;
  else if (local.name !== remote.name) summary = `${local.name || "Item"}: renamed to ${remote.name}`;

  return {
    key: `conflict:${remote.id}:${remote.updated_at || ""}`,
    summary,
    details: [
      `Local -> name: ${local.name || "none"}, section: ${local.section || "none"}, qty: ${local.quantity_text || "none"}, checked: ${Boolean(local.checked)}, deleted: ${Boolean(local.deleted_at)}, updated_at: ${local.updated_at || "none"}`,
      `Remote -> name: ${remote.name || "none"}, section: ${remote.section || "none"}, qty: ${remote.quantity_text || "none"}, checked: ${Boolean(remote.checked)}, deleted: ${Boolean(remote.deleted_at)}, updated_at: ${remote.updated_at || "none"}`
    ]
  };
}

async function enqueue(type, payload, table = "shopping_items") {
  state.pending.push({ type, payload, table });
  await persistLocal();
}

function mergeById(local, remote, pendingShoppingById = new Map()) {
  const byId = new Map(local.map((i) => [i.id, i]));
  for (const i of remote) {
    const localItem = byId.get(i.id);
    const pendingPayload = pendingShoppingById.get(i.id);
    if (localItem && pendingPayload) {
      const remoteTs = Date.parse(i.updated_at || 0) || 0;
      const localTs = Date.parse(localItem.updated_at || 0) || 0;
      const pendingTs = Date.parse(pendingPayload.updated_at || 0) || 0;
      // Prefer local state while a newer/equal pending write is still unsynced.
      if (Math.max(localTs, pendingTs) >= remoteTs) continue;
    }
    byId.set(i.id, localItem?.added_at && !i.added_at
      ? { ...i, added_at: localItem.added_at, added_by: localItem.added_by }
      : i);
  }
  return [...byId.values()];
}

function buildPendingShoppingPayloadMap() {
  const pendingShoppingById = new Map();
  for (const op of state.pending) {
    if (inferPendingTable(op) !== "shopping_items") continue;
    const id = op?.payload?.id;
    if (!id) continue;
    pendingShoppingById.set(id, op.payload);
  }
  return pendingShoppingById;
}

async function upsertSuggestion(name, section) {
  const normalizedName = normalizeItemName(name);
  if (!normalizedName) return;

  const key = canonicalNameKey(normalizedName);
  const existing = state.suggestions.find((s) => canonicalNameKey(s.name) === key);

  if (existing) {
    existing.name = normalizedName;
    if (section) existing.section = section;
    existing.use_count = (existing.use_count || 1) + 1;
    existing.last_used_at = new Date().toISOString();
  } else {
    state.suggestions.push({
      id: crypto.randomUUID(),
      household_id: APP_CONFIG.householdId,
      name: normalizedName,
      section,
      use_count: 1,
      last_used_at: new Date().toISOString()
    });
  }

  rebuildSuggestionIndex();
  await persistLocal();
  upsertSuggestionRemote(existing || state.suggestions[state.suggestions.length - 1]).catch(() => {});
}

async function seedSuggestionsFromItems() {
  let changed = false;
  for (const item of state.items) {
    if (!item?.name || item.deleted_at) continue;
    const name = normalizeItemName(item.name);
    if (!name) continue;
    const key = canonicalNameKey(name);
    const exists = state.suggestions.some((s) => canonicalNameKey(s.name) === key);
    if (exists) continue;

    state.suggestions.push({
      id: crypto.randomUUID(),
      household_id: APP_CONFIG.householdId,
      name,
      section: item.section || "",
      use_count: 1,
      last_used_at: new Date().toISOString()
    });
    changed = true;
  }

  rebuildSuggestionIndex();
  if (changed) await persistLocal();
}

async function setFavourite(name, favourite, fallbackSection = "") {
  const key = canonicalNameKey(name);
  if (!key) return;

  let found = false;
  for (const s of state.suggestions) {
    if (canonicalNameKey(s.name) !== key) continue;
    s.favourite = favourite;
    if (!s.section && fallbackSection) s.section = fallbackSection;
    found = true;
  }

  if (!found) {
    state.suggestions.push({
      id: crypto.randomUUID(),
      household_id: APP_CONFIG.householdId,
      name: normalizeItemName(name),
      section: fallbackSection || "",
      use_count: 1,
      last_used_at: new Date().toISOString(),
      favourite
    });
  }

  rebuildSuggestionIndex();
  await persistLocal();
  for (const s of state.suggestions.filter((x) => canonicalNameKey(x.name) === key)) {
    await upsertSuggestionRemote(s);
  }
}

async function setBigShop(name, bigShop, fallbackSection = "") {
  const key = canonicalNameKey(name);
  if (!key) return;

  let found = false;
  for (const s of state.suggestions) {
    if (canonicalNameKey(s.name) !== key) continue;
    s.big_shop = bigShop;
    if (!s.section && fallbackSection) s.section = fallbackSection;
    found = true;
  }

  if (!found) {
    state.suggestions.push({
      id: crypto.randomUUID(),
      household_id: APP_CONFIG.householdId,
      name: normalizeItemName(name),
      section: fallbackSection || "",
      use_count: 1,
      last_used_at: new Date().toISOString(),
      favourite: false,
      big_shop: bigShop
    });
  }

  rebuildSuggestionIndex();
  await persistLocal();
  for (const s of state.suggestions.filter((x) => canonicalNameKey(x.name) === key)) {
    await upsertSuggestionRemote(s);
  }
}

async function updateEntrySection(name, newSection) {
  const section = normalizeSection(newSection) || SECTIONS[0];
  const key = canonicalNameKey(name);
  if (!key) return;

  for (const s of state.suggestions) {
    if (canonicalNameKey(s.name) !== key) continue;
    s.section = section;
    await upsertSuggestionRemote(s);
  }

  for (const item of state.items) {
    if (item.deleted_at) continue;
    if (canonicalNameKey(item.name) !== key) continue;
    item.section = section;
    item.updated_at = new Date().toISOString();
    item.updated_by = currentUserId;
    await enqueue("upsert", item);
  }

  rebuildSuggestionIndex();
  await persistLocal();
}

async function deleteDatabaseEntry(name) {
  const key = canonicalNameKey(name);
  if (!key) return;

  const removed = state.suggestions.filter((s) => canonicalNameKey(s.name) === key);
  state.suggestions = state.suggestions.filter((s) => canonicalNameKey(s.name) !== key);
  rebuildSuggestionIndex();

  const affectedItems = state.items.filter((i) => !i.deleted_at && i.checked && canonicalNameKey(i.name) === key);
  for (const item of affectedItems) {
    item.deleted_at = new Date().toISOString();
    item.updated_at = new Date().toISOString();
    item.updated_by = currentUserId;
    await enqueue("upsert", item);
  }

  await persistLocal();
  await deleteSuggestionsRemote(removed);
}

async function renameDatabaseEntry(currentName, nextNameInput) {
  const currentKey = canonicalNameKey(currentName);
  const nextName = normalizeItemName(nextNameInput);
  const nextKey = canonicalNameKey(nextName);
  if (!currentKey || !nextKey || currentKey === nextKey) return;

  const matchingSuggestions = state.suggestions.filter((s) => canonicalNameKey(s.name) === currentKey);
  const existingTargetSuggestions = state.suggestions.filter((s) => canonicalNameKey(s.name) === nextKey);
  const combined = [...matchingSuggestions, ...existingTargetSuggestions];

  if (combined.length) {
    const primary = { ...combined[0] };
    const sectionCandidate = combined.find((s) => normalizeSection(s.section))?.section || "";
    const useCount = combined.reduce((max, s) => Math.max(max, s.use_count || 0), 0) || 1;
    const lastUsedAt = combined.reduce((latest, s) => {
      const value = s.last_used_at || "";
      return value > latest ? value : latest;
    }, "");

    primary.name = nextName;
    primary.section = sectionCandidate;
    primary.favourite = combined.some((s) => Boolean(s.favourite));
    primary.big_shop = combined.some((s) => Boolean(s.big_shop));
    primary.use_count = useCount;
    primary.last_used_at = lastUsedAt || new Date().toISOString();

    const combinedIds = new Set(combined.map((s) => s.id));
    const removedSuggestions = combined.filter((s) => s.id !== primary.id);
    state.suggestions = state.suggestions.filter((s) => !combinedIds.has(s.id));
    state.suggestions.push(primary);
    await upsertSuggestionRemote(primary);
    await deleteSuggestionsRemote(removedSuggestions);
  }

  for (const item of state.items) {
    if (item.deleted_at) continue;
    if (canonicalNameKey(item.name) !== currentKey) continue;
    item.name = nextName;
    item.updated_at = new Date().toISOString();
    item.updated_by = currentUserId;
    await enqueue("upsert", item);
  }

  rebuildSuggestionIndex();
  await persistLocal();
}

let weeklyWizard = null;
function getWeeklyWizard() {
  if (weeklyWizard) return weeklyWizard;
  weeklyWizard = createWizard({
    keyOf: canonicalNameKey,
    normalizeName: normalizeItemName,
    guessSection: (q) => guessSection(q),
    getMeals: () => [...state.meals].sort((a, b) => (a.name || "").localeCompare(b.name || "")),
    getMealItems: (mealId) => state.mealItems
      .filter((x) => x.meal_id === mealId)
      .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
    getFavourites: () => state.suggestions
      .filter((s) => s.favourite)
      .map((s) => ({ name: s.name, section: s.section || "" }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    getSuggestions: (query) => {
      const q = (query || "").trim().toLowerCase();
      if (q.length < 2) return [];
      return state.suggestions
        .filter((s) => s.name && s.name.toLowerCase().includes(q))
        .sort((x, y) => (y.use_count || 0) - (x.use_count || 0))
        .slice(0, 6)
        .map((s) => ({ name: s.name, section: s.section || "" }));
    },
    isOnList: (name) => getActiveUncheckedNameKeys().has(canonicalNameKey(name)),
    toast: showInfoToast,
    createMeal: createMealFromWizard,
    addToList: addWizardRowsToList
  });
  return weeklyWizard;
}

async function createMealFromWizard(name, items) {
  const mealName = normalizeItemName(name);
  if (!mealName || state.meals.some((m) => canonicalNameKey(m.name) === canonicalNameKey(mealName))) return;
  const meal = {
    id: crypto.randomUUID(),
    household_id: APP_CONFIG.householdId,
    name: mealName,
    updated_at: new Date().toISOString()
  };
  state.meals.push(meal);
  const mealItems = items.map((item, idx) => ({
    id: crypto.randomUUID(),
    meal_id: meal.id,
    household_id: APP_CONFIG.householdId,
    name: normalizeItemName(item.name),
    section: normalizeSection(item.section) || "",
    sort_order: idx,
    updated_at: new Date().toISOString()
  }));
  await replaceMealItems(meal.id, mealItems);
  await enqueue("upsert", meal, "meals");
  await persistLocal();
  renderMealEditorList();
  renderAddMealList();
}

// rows: [{ key, name, section, count }]. New ingredients are added to the big shop list;
// ones already on the list have their quantity bumped by how many times they are needed.
async function addWizardRowsToList(rows) {
  let added = 0;
  let updated = 0;
  const nowIso = new Date().toISOString();
  for (const row of rows) {
    const existing = state.items.find((i) => !i.deleted_at && !i.checked && canonicalNameKey(i.name) === row.key);
    if (existing) {
      const next = mergeQuantity(existing.quantity_text, row.count);
      if (next !== (existing.quantity_text || "")) {
        existing.quantity_text = next;
        existing.updated_at = nowIso;
        existing.updated_by = currentUserId;
        await enqueue("upsert", existing);
        updated += 1;
      }
      continue;
    }
    const name = normalizeItemName(row.name);
    const section = normalizeSection(row.section)
      || normalizeSection(state.suggestions.find((s) => canonicalNameKey(s.name) === row.key)?.section)
      || guessSection(name.toLowerCase())
      || SECTIONS[0];
    const item = {
      id: crypto.randomUUID(),
      household_id: APP_CONFIG.householdId,
      name,
      section,
      quantity_text: quantityForNew(row.count),
      checked: false,
      deleted_at: null,
      updated_at: nowIso,
      updated_by: currentUserId
    };
    stampAdded(item);
    state.items.push(item);
    await enqueue("upsert", item);
    await upsertSuggestion(name, section);
    added += 1;
  }
  render();
  syncNow();
  return { added, updated };
}

async function addFavouritesToList() {
  const active = new Set(
    state.items
      .filter((i) => !i.deleted_at && !i.checked)
      .map((i) => canonicalNameKey(i.name))
  );

  const favourites = state.suggestions.filter((s) => s.favourite);
  let lastAddedId = null;

  for (const s of favourites) {
    const key = canonicalNameKey(s.name);
    if (!key) continue;
    if (active.has(key)) {
      if (promoteDuplicate(key)) lastAddedId = lastAddedId || "promoted";
      continue;
    }

    const item = {
      id: crypto.randomUUID(),
      household_id: APP_CONFIG.householdId,
      name: normalizeItemName(s.name),
      section: normalizeSection(s.section) || guessSection(s.name.toLowerCase()) || SECTIONS[0],
      quantity_text: "",
      checked: false,
      deleted_at: null,
      updated_at: new Date().toISOString()
    };
    stampShopMode(item);

    stampAdded(item);
    state.items.push(item);
    active.add(key);
    await enqueue("upsert", item);
    lastAddedId = item.id;
  }

  if (lastAddedId) {
    if (lastAddedId !== "promoted") captureUndo("add", { id: lastAddedId });
    render();
    syncNow();
  }
}

async function checkAllActiveItems() {
  const activeItems = state.items.filter((i) => !i.deleted_at && !i.checked && !isHiddenByShopMode(i));
  if (!activeItems.length) {
    showInfoToast("No active items to check");
    return;
  }

  const previousItems = activeItems.map((item) => ({ ...item }));
  const nowIso = new Date().toISOString();
  for (const item of activeItems) {
    item.checked = true;
    item.updated_at = nowIso;
    await enqueue("upsert", item);
  }

  captureUndo("check-all", {
    name: `${activeItems.length} items`,
    action_message: "Checked all items",
    items: previousItems
  });
  render();
  syncNow();
}

async function syncSuggestionsFromRemote() {
  if (!supabase) return;
  const { data, error } = await apiSelectAll("suggestion_items", {
    columns: "*",
    eq: { household_id: APP_CONFIG.householdId }
  });
  if (error || !data) return;

  let changed = false;
  for (const remote of data) {
    const key = canonicalNameKey(remote.name);
    if (!key) continue;

    const local = state.suggestions.find((s) => canonicalNameKey(s.name) === key);
    if (!local) {
      state.suggestions.push({
        id: remote.id,
        household_id: remote.household_id,
        name: normalizeItemName(remote.name),
        section: remote.section || "",
        favourite: Boolean(remote.favourite),
        big_shop: Boolean(remote.big_shop),
        use_count: remote.use_count || 1,
        last_used_at: remote.last_used_at || new Date().toISOString()
      });
      changed = true;
      continue;
    }

    local.id = remote.id || local.id;
    local.section = remote.section || local.section || "";
    local.favourite = Boolean(remote.favourite);
    local.big_shop = Boolean(remote.big_shop);
    local.use_count = Math.max(local.use_count || 1, remote.use_count || 1);
    local.last_used_at = remote.last_used_at || local.last_used_at;
    changed = true;
  }

  if (changed) {
    rebuildSuggestionIndex();
    await persistLocal();
  }
}

async function syncMealsFromRemote() {
  if (!supabase) return;
  const { data: mealRows, error: mealError } = await apiSelectAll("meals", {
    columns: "*",
    eq: { household_id: APP_CONFIG.householdId }
  });
  if (mealError || !mealRows) return;

  const { data: mealItemRows, error: itemError } = await apiSelectAll("meal_items", {
    columns: "*",
    eq: { household_id: APP_CONFIG.householdId }
  });
  if (itemError || !mealItemRows) return;

  const remoteMeals = mealRows.map((m) => ({
    id: m.id,
    household_id: m.household_id,
    name: normalizeItemName(m.name),
    updated_at: m.updated_at || new Date().toISOString()
  }));
  const remoteMealItems = mealItemRows.map((x) => ({
    id: x.id,
    meal_id: x.meal_id,
    household_id: x.household_id,
    name: normalizeItemName(x.name),
    section: x.section || "",
    sort_order: x.sort_order || 0,
    updated_at: x.updated_at || new Date().toISOString()
  }));

  // Merge remote onto local so unsynced local edits are not dropped from UI.
  state.meals = mergeById(state.meals, remoteMeals);
  state.mealItems = mergeById(state.mealItems, remoteMealItems);
  await persistLocal();
  renderAddMealList();
  renderMealEditorList();
}

async function upsertSuggestionRemote(suggestion) {
  if (!supabase || !suggestion) return;

  const payload = {
    id: suggestion.id,
    household_id: APP_CONFIG.householdId,
    name: normalizeItemName(suggestion.name),
    section: suggestion.section || "",
    favourite: Boolean(suggestion.favourite),
    big_shop: Boolean(suggestion.big_shop),
    use_count: suggestion.use_count || 1,
    last_used_at: suggestion.last_used_at || new Date().toISOString()
  };

  const { error } = await apiUpsert("suggestion_items", payload);
  if (!error && suggestion.id) return;

  const { data } = await apiSelectAll("suggestion_items", {
    columns: "id",
    eq: { household_id: APP_CONFIG.householdId, name: payload.name }
  });

  if (data?.[0]?.id) suggestion.id = data[0].id;
}

async function deleteSuggestionsRemote(removedSuggestions) {
  if (!supabase || !removedSuggestions?.length) return;
  for (const s of removedSuggestions) {
    if (s.id) {
      await apiDelete("suggestion_items", { eq: { id: s.id } });
    } else {
      await apiDelete("suggestion_items", {
        eq: { household_id: APP_CONFIG.householdId },
        ilike: { name: s.name }
      });
    }
  }
}

function rebuildSuggestionIndex() {
  state.suggestionIndex = state.suggestions.map((s) => ({
    name: s.name,
    nameLower: (s.name || "").toLowerCase(),
    use_count: s.use_count || 0
  }));
}

function getActiveUncheckedNameKeys() {
  const keys = new Set();
  for (const item of state.items) {
    if (item.deleted_at || item.checked) continue;
    const key = canonicalNameKey(item.name);
    if (!key) continue;
    keys.add(key);
  }
  return keys;
}

function isActiveDuplicateName(name) {
  const key = canonicalNameKey(name);
  if (!key) return false;
  return getActiveUncheckedNameKeys().has(key);
}

function isFavouriteItem(item) {
  const key = canonicalNameKey(item?.name);
  if (!key) return false;
  return state.suggestions.some((s) => canonicalNameKey(s.name) === key && Boolean(s.favourite));
}

function getItemStatusPrefix(item) {
  let prefix = "";
  if (isFavouriteItem(item)) prefix += "★ ";
  return prefix;
}

async function loadLocal() {
  const db = await dbPromise;
  state.items = (await idbGet(db, "state", "items")) || [];
  state.suggestions = (await idbGet(db, "state", "suggestions")) || [];
  state.pending = (await idbGet(db, "state", "pending")) || [];
  state.meals = (await idbGet(db, "state", "meals")) || [];
  state.mealItems = (await idbGet(db, "state", "mealItems")) || [];
  const settings = await idbGet(db, "state", "settings");
  if (settings?.shopMode === "small" || settings?.shopMode === "big") {
    state.shopMode = settings.shopMode;
    state.shopModeUpdatedAt = settings.shopModeUpdatedAt || null;
  }
  rebuildSuggestionIndex();
}

async function persistLocal() {
  const db = await dbPromise;
  await idbSet(db, "state", "items", state.items);
  await idbSet(db, "state", "suggestions", state.suggestions);
  await idbSet(db, "state", "pending", state.pending);
  await idbSet(db, "state", "meals", state.meals);
  await idbSet(db, "state", "mealItems", state.mealItems);
  await idbSet(db, "state", "settings", { shopMode: state.shopMode, shopModeUpdatedAt: state.shopModeUpdatedAt });
}

async function apiUpsert(table, payload) {
  return apiRequest({
    table,
    method: "POST",
    query: { on_conflict: "id" },
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: Array.isArray(payload) ? payload : [payload]
  });
}

async function apiSelect(table, { columns = "*", eq = {}, is = {}, ilike = {}, order, limit, offset } = {}) {
  const query = { select: columns };
  if (order) query.order = order;
  if (limit != null) query.limit = String(limit);
  if (offset) query.offset = String(offset);
  for (const [k, v] of Object.entries(eq)) query[k] = `eq.${encodeFilterValue(v)}`;
  for (const [k, v] of Object.entries(is)) query[k] = `is.${v}`;
  for (const [k, v] of Object.entries(ilike)) query[k] = `ilike.${encodeFilterValue(v)}`;
  return apiRequest({ table, method: "GET", query });
}

// The REST API returns at most a fixed number of rows per request (1000 by default), so a
// plain select silently drops rows once a table grows past that -- which made newer items
// vanish on other devices. Page through with a stable order until a page comes back empty.
async function apiSelectAll(table, opts = {}) {
  const rows = [];
  for (let page = 0; page < 200; page++) {
    const { data, error } = await apiSelect(table, { ...opts, order: "id.asc", limit: 1000, offset: rows.length });
    if (error) return { data: null, error };
    if (!data?.length) break;
    rows.push(...data);
  }
  return { data: rows, error: null };
}

async function apiDelete(table, { eq = {}, ilike = {}, inList = {} } = {}) {
  const query = {};
  for (const [k, v] of Object.entries(inList)) query[k] = `in.(${v.map(encodeFilterValue).join(",")})`;
  for (const [k, v] of Object.entries(eq)) query[k] = `eq.${encodeFilterValue(v)}`;
  for (const [k, v] of Object.entries(ilike)) query[k] = `ilike.${encodeFilterValue(v)}`;
  return apiRequest({ table, method: "DELETE", query });
}

async function apiRequest({ table, method, query = {}, headers = {}, body }) {
  if (!supabase) return { data: null, error: { message: "Supabase not configured" } };

  await refreshAccessToken();
  // The backend only grants the "authenticated" role access (see
  // supabase/migrations/2026-10-24_require_authenticated_access.sql); never
  // fall back to the anon key here, or every write silently reduces to an
  // unauthenticated request that RLS will reject anyway.
  if (!accessToken) return { data: null, error: { message: "Not signed in" } };
  const qs = new URLSearchParams(query).toString();
  const url = `${supabase.url}/rest/v1/${table}${qs ? `?${qs}` : ""}`;

  const send = async () => {
    // Don't wait on a dead connection: give up after a few seconds and treat it as offline.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS);
    try {
      return await fetch(url, {
        method,
        headers: {
          apikey: supabase.anonKey,
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "Accept-Profile": APP_CONFIG.supabaseSchema || "public",
          "Content-Profile": APP_CONFIG.supabaseSchema || "public",
          ...headers
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let res = await send();
    // An expired token: refresh it quietly and retry once.
    if (res.status === 401 && (await trySilentReauth(true))) res = await send();

    let data = null;
    const text = await res.text();
    if (text) {
      try { data = JSON.parse(text); } catch { data = null; }
    }

    if (!res.ok) {
      return { data: null, error: { message: data?.message || data?.error || `${res.status} ${res.statusText}` } };
    }

    return { data, error: null };
  } catch (err) {
    const timedOut = err?.name === "AbortError";
    return { data: null, error: { message: timedOut ? "timeout" : err?.message || "network error" } };
  }
}

function encodeFilterValue(value) {
  return String(value).replaceAll(",", "\\,");
}

function normalizeItemName(value) {
  const compact = (value || "").trim().replace(/\s+/g, " ");
  if (!compact) return "";
  return compact
    .split(" ")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

function canonicalNameKey(value) {
  return (value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, "");
}

function normalizeSection(raw) {
  if (!raw) return "";
  const r = raw.toLowerCase();
  const match = SECTIONS.find((s) => s.toLowerCase() === r);
  return match || "";
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }

  return prev[b.length];
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("shopping-list-db", 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("state");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbGet(db, store, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readonly");
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbSet(db, store, key, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    const req = tx.objectStore(store).put(value, key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}
