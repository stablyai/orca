var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// orca-terminal-shortcuts-entry.ts
var orca_terminal_shortcuts_entry_exports = {};
__export(orca_terminal_shortcuts_entry_exports, {
  TERMINAL_SHORTCUT_SPECIAL_KEYS: () => TERMINAL_SHORTCUT_SPECIAL_KEYS,
  buildSavedTerminalShortcutKey: () => buildSavedTerminalShortcutKey,
  describeBuiltInShortcut: () => describeBuiltInShortcut,
  normalizeShortcutKeyInput: () => normalizeShortcutKeyInput,
  terminalAccessoryLayout: () => terminalAccessoryLayout,
  terminalAccessoryLayoutPreference: () => terminalAccessoryLayoutPreference
});
module.exports = __toCommonJS(orca_terminal_shortcuts_entry_exports);

// src/shared/terminal/protocol/input-modes/terminal-modified-enter-encoding.ts
var TERMINAL_KITTY_SHIFT_ENTER_INPUT = "\x1B[13;2u";
var TERMINAL_KITTY_ALT_ENTER_INPUT = "\x1B[13;3u";
var TERMINAL_CSI_U_CTRL_ENTER_INPUT = "\x1B[13;5u";
var TERMINAL_CTRL_BACKSPACE_INPUT = "";

// mobile/src/terminal/key-input/terminal-key-definitions.ts
var SPECIAL_KEY_LABELS = {
  escape: "Esc",
  tab: "Tab",
  enter: "Enter",
  backspace: "\u232B",
  delete: "Del",
  insert: "Ins",
  arrowUp: "\u2191",
  arrowDown: "\u2193",
  arrowLeft: "\u2190",
  arrowRight: "\u2192",
  home: "Home",
  end: "End",
  pageUp: "PgUp",
  pageDown: "PgDn",
  space: "Space",
  f1: "F1",
  f2: "F2",
  f3: "F3",
  f4: "F4",
  f5: "F5",
  f6: "F6",
  f7: "F7",
  f8: "F8",
  f9: "F9",
  f10: "F10",
  f11: "F11",
  f12: "F12"
};
var SPECIAL_KEY_ACCESSIBILITY_LABELS = {
  escape: "Escape",
  tab: "Tab",
  enter: "Enter",
  backspace: "Backspace",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageUp: "Page up",
  pageDown: "Page down",
  space: "Space",
  f1: "F1",
  f2: "F2",
  f3: "F3",
  f4: "F4",
  f5: "F5",
  f6: "F6",
  f7: "F7",
  f8: "F8",
  f9: "F9",
  f10: "F10",
  f11: "F11",
  f12: "F12"
};
var forwardDeleteLabel = (t) => t("terminal.keyDefinitions.forwardDelete", "Forward delete");
var TRANSLATED_SPECIAL_KEY_ACCESSIBILITY_LABELS = {
  delete: forwardDeleteLabel,
  arrowUp: (t) => t("terminal.keyDefinitions.arrowUp", "Arrow up"),
  arrowDown: (t) => t("terminal.keyDefinitions.arrowDown", "Arrow down"),
  arrowLeft: (t) => t("terminal.keyDefinitions.arrowLeft", "Arrow left"),
  arrowRight: (t) => t("terminal.keyDefinitions.arrowRight", "Arrow right")
};
function terminalSpecialKeyAccessibilityLabel(id, t) {
  return TRANSLATED_SPECIAL_KEY_ACCESSIBILITY_LABELS[id]?.(t) ?? SPECIAL_KEY_ACCESSIBILITY_LABELS[id] ?? id;
}
var TRANSLATED_ACCESSORY_KEY_ACCESSIBILITY_LABELS = {
  delete: forwardDeleteLabel,
  arrowUp: (t) => t("terminal.keyDefinitions.accessoryArrowUp", "Arrow Up"),
  arrowDown: (t) => t("terminal.keyDefinitions.accessoryArrowDown", "Arrow Down"),
  arrowLeft: (t) => t("terminal.keyDefinitions.accessoryArrowLeft", "Arrow Left"),
  arrowRight: (t) => t("terminal.keyDefinitions.accessoryArrowRight", "Arrow Right"),
  ctrlC: (t) => t("terminal.keyDefinitions.interruptTerminal", "Interrupt terminal"),
  ctrlD: (t) => t("terminal.keyDefinitions.sendEof", "Send EOF"),
  ctrlL: (t) => t("terminal.keyDefinitions.clearScreen", "Clear screen"),
  ctrlZ: (t) => t("terminal.keyDefinitions.suspendProcess", "Suspend process"),
  ctrlR: (t) => t("terminal.keyDefinitions.reverseSearch", "Reverse search"),
  ctrlA: (t) => t("terminal.keyDefinitions.startOfLine", "Start of line"),
  ctrlE: (t) => t("terminal.keyDefinitions.endOfLine", "End of line"),
  ctrlW: (t) => t("terminal.keyDefinitions.deleteWordBackward", "Delete word backward"),
  ctrlU: (t) => t("terminal.keyDefinitions.clearLineBeforeCursor", "Clear line before cursor")
};
function terminalAccessoryKeyAccessibilityLabel(key, t) {
  return TRANSLATED_ACCESSORY_KEY_ACCESSIBILITY_LABELS[key.id]?.(t) ?? key.accessibilityLabel;
}
var TERMINAL_SHORTCUT_SPECIAL_KEY_DEFINITIONS = [
  "escape",
  "tab",
  "enter",
  "backspace",
  "delete",
  "insert",
  "arrowUp",
  "arrowDown",
  "arrowLeft",
  "arrowRight",
  "home",
  "end",
  "pageUp",
  "pageDown",
  "space",
  "f1",
  "f2",
  "f3",
  "f4",
  "f5",
  "f6",
  "f7",
  "f8",
  "f9",
  "f10",
  "f11",
  "f12"
].map((id) => ({
  id,
  label: SPECIAL_KEY_LABELS[id]
}));
var TERMINAL_ACCESSORY_KEY_DEFINITIONS = [
  { id: "escape", label: "Esc", bytes: "\x1B", accessibilityLabel: "Escape" },
  { id: "tab", label: "Tab", bytes: "	", accessibilityLabel: "Tab" },
  { id: "enter", label: "Enter", bytes: "\r", accessibilityLabel: "Enter" },
  { id: "shiftTab", label: "\u21E7Tab", bytes: "\x1B[Z", accessibilityLabel: "Shift Tab" },
  { id: "space", label: "Space", bytes: " ", accessibilityLabel: "Space" },
  { id: "backspace", label: "\u232B", bytes: "\x7F", accessibilityLabel: "Backspace", repeatable: true },
  {
    id: "delete",
    label: "Del",
    bytes: "\x1B[3~",
    repeatable: true
  },
  {
    id: "arrowUp",
    label: "\u2191",
    bytes: "\x1B[A",
    repeatable: true
  },
  {
    id: "arrowDown",
    label: "\u2193",
    bytes: "\x1B[B",
    repeatable: true
  },
  {
    id: "arrowLeft",
    label: "\u2190",
    bytes: "\x1B[D",
    repeatable: true
  },
  {
    id: "arrowRight",
    label: "\u2192",
    bytes: "\x1B[C",
    repeatable: true
  },
  {
    id: "ctrlC",
    label: "Ctrl+C",
    bytes: ""
  },
  {
    id: "ctrlD",
    label: "Ctrl+D",
    bytes: ""
  },
  {
    id: "ctrlL",
    label: "Ctrl+L",
    bytes: "\f"
  },
  {
    id: "ctrlZ",
    label: "Ctrl+Z",
    bytes: ""
  },
  {
    id: "ctrlR",
    label: "Ctrl+R",
    bytes: ""
  },
  {
    id: "ctrlA",
    label: "Ctrl+A",
    bytes: ""
  },
  {
    id: "ctrlE",
    label: "Ctrl+E",
    bytes: ""
  },
  {
    id: "ctrlW",
    label: "Ctrl+W",
    bytes: ""
  },
  {
    id: "ctrlU",
    label: "Ctrl+U",
    bytes: ""
  }
];

// mobile/src/terminal/key-input/terminal-accessory-keys.ts
var ESC = "\x1B";
var MODIFIER_LABELS = {
  ctrl: "Ctrl",
  alt: "Alt",
  shift: "Shift"
};
var MODIFIER_ORDER = ["ctrl", "alt", "shift"];
var SHIFTED_PRINTABLE = {
  "`": "~",
  "1": "!",
  "2": "@",
  "3": "#",
  "4": "$",
  "5": "%",
  "6": "^",
  "7": "&",
  "8": "*",
  "9": "(",
  "0": ")",
  "-": "_",
  "=": "+",
  "[": "{",
  "]": "}",
  "\\": "|",
  ";": ":",
  "'": '"',
  ",": "<",
  ".": ">",
  "/": "?"
};
var CTRL_PRINTABLE_BYTES = {
  " ": "\0",
  "@": "\0",
  "2": "\0",
  "3": "\x1B",
  "4": "",
  "5": "",
  "6": "",
  "7": "",
  "8": "\x7F",
  "/": "",
  "`": "\0",
  "[": "\x1B",
  "{": "\x1B",
  "\\": "",
  "|": "",
  "]": "",
  "}": "",
  "^": "",
  "~": "",
  _: "",
  "?": "\x7F"
};
var CSI_FINAL_SPECIAL_KEYS = {
  arrowUp: "A",
  arrowDown: "B",
  arrowRight: "C",
  arrowLeft: "D",
  home: "H",
  end: "F",
  f1: "P",
  f2: "Q",
  f3: "R",
  f4: "S"
};
var SS3_BASE_SPECIAL_KEYS = /* @__PURE__ */ new Set(["f1", "f2", "f3", "f4"]);
var CSI_TILDE_SPECIAL_KEYS = {
  insert: 2,
  delete: 3,
  pageUp: 5,
  pageDown: 6,
  f5: 15,
  f6: 17,
  f7: 18,
  f8: 19,
  f9: 20,
  f10: 21,
  f11: 23,
  f12: 24
};
function buildTerminalShortcutKey(binding) {
  const key = normalizeShortcutKey(binding.key);
  if (!key) {
    return null;
  }
  const modifiers = normalizeModifiers(binding.modifiers);
  const bytes = buildShortcutBytes(key, modifiers);
  if (bytes == null) {
    return null;
  }
  const label = formatShortcutLabel(key, modifiers);
  return {
    label,
    bytes,
    accessibilityLabel: label.replaceAll("+", " ")
  };
}
function buildSavedTerminalShortcutKey(binding) {
  const key = normalizeShortcutKey(binding.key);
  if (!key || !sendsOwnBytes(key, normalizeModifiers(binding.modifiers))) {
    return null;
  }
  return buildTerminalShortcutKey(binding);
}
function sendsOwnBytes(key, modifiers) {
  if (key === "enter" && modifiers.length > 1) {
    return false;
  }
  const bytes = buildShortcutBytes(key, modifiers);
  if (bytes == null) {
    return false;
  }
  for (let subset = 0; subset < (1 << modifiers.length) - 1; subset += 1) {
    const plainer = modifiers.filter(
      (_held, index) => (subset & 1 << index) !== 0
    );
    if (buildShortcutBytes(key, plainer) === bytes) {
      return false;
    }
  }
  return true;
}
function normalizeShortcutKeyInput(value) {
  const chars = Array.from(value);
  const firstVisible = chars.find((char) => char !== "\n" && char !== "\r" && char !== "	");
  if (!firstVisible) {
    return null;
  }
  return normalizeShortcutKey(firstVisible);
}
function buildShortcutBytes(key, modifiers) {
  if (key === "space") {
    return buildPrintableShortcutBytes(" ", modifiers);
  }
  const csiFinal = CSI_FINAL_SPECIAL_KEYS[key];
  if (csiFinal) {
    if (SS3_BASE_SPECIAL_KEYS.has(key) && csiModifierParameter(modifiers) === 1) {
      return `${ESC}O${csiFinal}`;
    }
    return buildCsiFinalShortcut(csiFinal, modifiers);
  }
  const csiTilde = CSI_TILDE_SPECIAL_KEYS[key];
  if (csiTilde) {
    return buildCsiTildeShortcut(csiTilde, modifiers);
  }
  if (key === "tab") {
    if (modifiers.includes("shift") && !modifiers.includes("ctrl") && !modifiers.includes("alt")) {
      return `${ESC}[Z`;
    }
    const bytes = "	";
    return modifiers.includes("alt") ? `${ESC}${bytes}` : bytes;
  }
  if (key === "escape") {
    const bytes = ESC;
    return modifiers.includes("alt") ? `${ESC}${bytes}` : bytes;
  }
  if (key === "enter") {
    if (hasOnlyModifier(modifiers, "shift")) {
      return TERMINAL_KITTY_SHIFT_ENTER_INPUT;
    }
    if (hasOnlyModifier(modifiers, "ctrl")) {
      return TERMINAL_CSI_U_CTRL_ENTER_INPUT;
    }
    if (hasOnlyModifier(modifiers, "alt")) {
      return TERMINAL_KITTY_ALT_ENTER_INPUT;
    }
    const bytes = "\r";
    return modifiers.includes("alt") ? `${ESC}${bytes}` : bytes;
  }
  if (key === "backspace") {
    if (hasOnlyModifier(modifiers, "ctrl")) {
      return TERMINAL_CTRL_BACKSPACE_INPUT;
    }
    const bytes = modifiers.includes("ctrl") ? "\b" : "\x7F";
    return modifiers.includes("alt") ? `${ESC}${bytes}` : bytes;
  }
  if (isPrintableShortcutKey(key)) {
    return buildPrintableShortcutBytes(key, modifiers);
  }
  return null;
}
function hasOnlyModifier(modifiers, modifier) {
  return modifiers.length === 1 && modifiers[0] === modifier;
}
function buildPrintableShortcutBytes(key, modifiers) {
  const shifted = modifiers.includes("shift") ? applyShift(key) : key;
  let bytes = shifted;
  if (modifiers.includes("ctrl")) {
    const ctrlBytes = controlBytesForPrintable(shifted);
    if (ctrlBytes == null) {
      return null;
    }
    bytes = ctrlBytes;
  }
  return modifiers.includes("alt") ? `${ESC}${bytes}` : bytes;
}
function buildCsiFinalShortcut(final, modifiers) {
  const parameter = csiModifierParameter(modifiers);
  return parameter === 1 ? `${ESC}[${final}` : `${ESC}[1;${parameter}${final}`;
}
function buildCsiTildeShortcut(code, modifiers) {
  const parameter = csiModifierParameter(modifiers);
  return parameter === 1 ? `${ESC}[${code}~` : `${ESC}[${code};${parameter}~`;
}
function csiModifierParameter(modifiers) {
  let parameter = 1;
  if (modifiers.includes("shift")) {
    parameter += 1;
  }
  if (modifiers.includes("alt")) {
    parameter += 2;
  }
  if (modifiers.includes("ctrl")) {
    parameter += 4;
  }
  return parameter;
}
function controlBytesForPrintable(key) {
  const lower = key.toLowerCase();
  if (lower >= "a" && lower <= "z") {
    return String.fromCharCode(lower.charCodeAt(0) - 96);
  }
  return CTRL_PRINTABLE_BYTES[key] ?? null;
}
function applyShift(key) {
  if (key >= "a" && key <= "z") {
    return key.toUpperCase();
  }
  if (key >= "A" && key <= "Z") {
    return key;
  }
  return SHIFTED_PRINTABLE[key] ?? key;
}
function normalizeModifiers(modifiers) {
  const selected = new Set(modifiers);
  return MODIFIER_ORDER.filter((modifier) => selected.has(modifier));
}
function normalizeShortcutKey(key) {
  if (SPECIAL_KEY_LABELS[key]) {
    return key;
  }
  if (key.length === 1 && isPrintableShortcutKey(key)) {
    return key >= "A" && key <= "Z" ? key.toLowerCase() : key;
  }
  return null;
}
function isPrintableShortcutKey(key) {
  return key.length === 1 && key >= " " && key <= "~";
}
function formatShortcutLabel(key, modifiers) {
  const modifierLabels = modifiers.map((modifier) => MODIFIER_LABELS[modifier]);
  return [...modifierLabels, displayKeyLabel(key)].join("+");
}
function displayKeyLabel(key) {
  if (SPECIAL_KEY_LABELS[key]) {
    return SPECIAL_KEY_LABELS[key];
  }
  if (key === " ") {
    return "Space";
  }
  return key.length === 1 && key >= "a" && key <= "z" ? key.toUpperCase() : key;
}

// mobile/src/terminal/key-input/terminal-toolbar-items.ts
var TERMINAL_TOOLBAR_ACTION_IDS = ["dpad", "shortcuts", "paste", "history"];
var TERMINAL_TOOLBAR_MODIFIER_IDS = ["ctrl", "alt"];
var CUSTOM_TOOLBAR_ITEM_PREFIX = "custom:";
var FIXED_IDS = /* @__PURE__ */ new Set([
  ...TERMINAL_TOOLBAR_ACTION_IDS,
  ...TERMINAL_TOOLBAR_MODIFIER_IDS,
  ...TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => key.id)
]);
function isActionId(id) {
  return TERMINAL_TOOLBAR_ACTION_IDS.some((action) => action === id);
}
function isModifierId(id) {
  return TERMINAL_TOOLBAR_MODIFIER_IDS.some((modifier) => modifier === id);
}
function terminalToolbarItem(id) {
  if (isActionId(id)) {
    return { kind: "action", id };
  }
  if (isModifierId(id)) {
    return { kind: "modifier", id };
  }
  if (id.startsWith(CUSTOM_TOOLBAR_ITEM_PREFIX) && id.length > CUSTOM_TOOLBAR_ITEM_PREFIX.length) {
    return { kind: "custom", id, customId: id.slice(CUSTOM_TOOLBAR_ITEM_PREFIX.length) };
  }
  return FIXED_IDS.has(id) ? { kind: "key", id } : null;
}
function normalizeTerminalToolbarItemIds(value) {
  if (!Array.isArray(value)) {
    return null;
  }
  const seen = /* @__PURE__ */ new Set();
  const ids = [];
  for (const id of value) {
    if (typeof id === "string" && !seen.has(id) && terminalToolbarItem(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

// mobile/src/terminal/key-input/terminal-accessory-layout.ts
function toolbarField(value) {
  const ids = normalizeTerminalToolbarItemIds(value);
  return ids ? { toolbarItemIds: ids } : {};
}
function builtInIds() {
  return TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => key.id);
}
function defaultPreference(ids = builtInIds(), directionPadAvailable = false) {
  return {
    version: 2,
    orderedBuiltInIds: [...ids],
    visibleBuiltInIds: directionPadAvailable ? ids.filter((id) => !id.startsWith("arrow")) : [...ids],
    directionPadEnabled: true,
    smartRail: true
  };
}
function stringArray(value) {
  if (!Array.isArray(value)) {
    return null;
  }
  return value.every((item) => typeof item === "string") ? value : null;
}
function dedupeKnownIds(ids, builtInSet) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const id of ids) {
    if (!builtInSet.has(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    out.push(id);
  }
  return out;
}
function insertMissingBuiltInIds(ordered, currentBuiltInIds) {
  const present = new Set(ordered);
  const out = [...ordered];
  const inserted = [];
  for (let i = 0; i < currentBuiltInIds.length; i++) {
    const id = currentBuiltInIds[i];
    if (present.has(id)) {
      continue;
    }
    let insertAt = 0;
    for (let j = i - 1; j >= 0; j--) {
      const at = out.indexOf(currentBuiltInIds[j]);
      if (at !== -1) {
        insertAt = at + 1;
        break;
      }
    }
    out.splice(insertAt, 0, id);
    present.add(id);
    inserted.push(id);
  }
  return { ordered: out, inserted };
}
function normalizeTerminalAccessoryLayoutPreference(value, currentBuiltInIds = builtInIds(), directionPadAvailable = false) {
  const fallback = defaultPreference(currentBuiltInIds, directionPadAvailable);
  if (!value || typeof value !== "object") {
    return fallback;
  }
  const candidate = {
    version: "version" in value ? value.version : void 0,
    orderedBuiltInIds: "orderedBuiltInIds" in value ? value.orderedBuiltInIds : void 0,
    visibleBuiltInIds: "visibleBuiltInIds" in value ? value.visibleBuiltInIds : void 0,
    knownBuiltInIds: "knownBuiltInIds" in value ? value.knownBuiltInIds : void 0,
    directionPadEnabled: "directionPadEnabled" in value ? value.directionPadEnabled : void 0,
    agentKeys: "agentKeys" in value ? value.agentKeys : void 0,
    toolbarItemIds: "toolbarItemIds" in value ? value.toolbarItemIds : void 0
  };
  const builtInSet = new Set(currentBuiltInIds);
  if (candidate.version === 2) {
    const orderedInput = stringArray(candidate.orderedBuiltInIds);
    const visibleInput = stringArray(candidate.visibleBuiltInIds);
    if (!orderedInput || !visibleInput) {
      return fallback;
    }
    const { ordered, inserted } = insertMissingBuiltInIds(
      dedupeKnownIds(orderedInput, builtInSet),
      currentBuiltInIds
    );
    const visibleSet = new Set(dedupeKnownIds(visibleInput, builtInSet));
    for (const id of inserted) {
      visibleSet.add(id);
    }
    return {
      version: 2,
      directionPadEnabled: candidate.directionPadEnabled !== false,
      smartRail: candidate.agentKeys !== false,
      orderedBuiltInIds: ordered,
      visibleBuiltInIds: ordered.filter((id) => visibleSet.has(id)),
      ...toolbarField(candidate.toolbarItemIds)
    };
  }
  if (candidate.version === 1) {
    const visibleInput = stringArray(candidate.visibleBuiltInIds);
    const knownInput = stringArray(candidate.knownBuiltInIds);
    if (!visibleInput || !knownInput) {
      return fallback;
    }
    const knownInputSet = new Set(knownInput.filter((id) => builtInSet.has(id)));
    const visibleSet = new Set(dedupeKnownIds(visibleInput, builtInSet));
    for (const id of currentBuiltInIds) {
      if (!knownInputSet.has(id)) {
        visibleSet.add(id);
      }
    }
    return {
      version: 2,
      directionPadEnabled: candidate.directionPadEnabled !== false,
      smartRail: candidate.agentKeys !== false,
      orderedBuiltInIds: [...currentBuiltInIds],
      visibleBuiltInIds: currentBuiltInIds.filter((id) => visibleSet.has(id))
    };
  }
  return fallback;
}
function createTerminalAccessoryLayoutPreference(layout, currentBuiltInIds = builtInIds()) {
  const builtInSet = new Set(currentBuiltInIds);
  const { ordered } = insertMissingBuiltInIds(
    dedupeKnownIds(layout.orderedBuiltInIds, builtInSet),
    currentBuiltInIds
  );
  const visibleSet = new Set(dedupeKnownIds(layout.visibleBuiltInIds, builtInSet));
  return {
    version: 2,
    directionPadEnabled: layout.directionPadEnabled !== false,
    smartRail: layout.smartRail !== false,
    agentKeys: layout.smartRail !== false,
    orderedBuiltInIds: ordered,
    visibleBuiltInIds: ordered.filter((id) => visibleSet.has(id)),
    ...toolbarField(layout.toolbarItemIds)
  };
}

// orca:orca-diagnostic-translation
var translator;
function withTranslation(next, describe) {
  const previous = translator;
  translator = next;
  try {
    return describe();
  } finally {
    translator = previous;
  }
}
function translate(key, fallback, values) {
  const text = translator?.(key, fallback) ?? fallback;
  return values ? text.replace(/{{(\w+)}}/g, (token, name) => values[name] ?? token) : text;
}

// orca-terminal-shortcuts-entry.ts
var TERMINAL_SHORTCUT_SPECIAL_KEYS = TERMINAL_SHORTCUT_SPECIAL_KEY_DEFINITIONS.map((key) => ({
  id: key.id,
  label: key.label,
  accessibilityLabel: terminalSpecialKeyAccessibilityLabel(key.id, translate)
}));
function terminalAccessoryLayout(value, directionPadAvailable) {
  return normalizeTerminalAccessoryLayoutPreference(value, void 0, directionPadAvailable);
}
function terminalAccessoryLayoutPreference(layout) {
  return createTerminalAccessoryLayoutPreference(layout);
}
function describeBuiltInShortcut(id, translator2) {
  const key = TERMINAL_ACCESSORY_KEY_DEFINITIONS.find((entry) => entry.id === id);
  return withTranslation(translator2, () => key ? { label: key.label, title: terminalAccessoryKeyAccessibilityLabel(key, translate) ?? key.label } : { label: id, title: id });
}
