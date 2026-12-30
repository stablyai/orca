var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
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
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

// orca-agent-list-entry.ts
var orca_agent_list_entry_exports = {};
__export(orca_agent_list_entry_exports, {
  agentListPreview: () => agentListPreview,
  agentListRowsIn: () => agentListRowsIn,
  agentStatusGroup: () => agentStatusGroup,
  buildAgentList: () => buildAgentList,
  formatAgentTypeLabel: () => formatAgentTypeLabel,
  installRuntime: () => installRuntime,
  selectActiveAgents: () => selectActiveAgents,
  selectAgentsNeedingYou: () => selectAgentsNeedingYou,
  summarizeAgentListHosts: () => summarizeAgentListHosts
});
module.exports = __toCommonJS(orca_agent_list_entry_exports);

// orca:orca-diagnostic-runtime
var parseUrl;
var encodeText;
var decodeText;
function installRuntime(url, encode, decode) {
  parseUrl = url;
  encodeText = encode;
  decodeText = decode;
}
var TextEncoder = class {
  encode(value) {
    return encodeText(value);
  }
};
var TextDecoder = class {
  decode(value) {
    return decodeText(value);
  }
};

// src/shared/agent-launch/catalog/tui-agent-display-names.ts
var TUI_AGENT_DISPLAY_NAMES = {
  claude: "Claude",
  "claude-agent-teams": "Claude Agent Teams",
  codebuddy: "CodeBuddy",
  openclaude: "OpenClaude",
  codex: "Codex",
  devin: "Devin",
  ante: "Ante",
  trae: "Trae",
  muse: "Muse",
  dsh: "DeepSeek Harness",
  reasonix: "Reasonix",
  zcode: "ZCode",
  autohand: "Autohand Code",
  opencode: "OpenCode",
  opencode2: "OpenCode 2",
  "mimo-code": "MiMo Code",
  "minimax-code": "MiniMax Code",
  pi: "Pi",
  omp: "OMP",
  "prime-agent": "Prime Agent",
  qoder: "Qoder CLI",
  "qoder-cn": "Qoder CLI China",
  gemini: "Gemini",
  antigravity: "Antigravity",
  aider: "Aider",
  goose: "Goose",
  amp: "Amp",
  kilo: "Kilocode",
  kiro: "Kiro",
  crush: "Charm",
  aug: "Auggie",
  cline: "Cline",
  codebuff: "Codebuff",
  freebuff: "Freebuff",
  "command-code": "Command Code",
  continue: "Continue",
  cursor: "Cursor",
  droid: "Droid",
  kimi: "Kimi",
  "mistral-vibe": "Mistral Vibe",
  "qwen-code": "Qwen Code",
  rovo: "Rovo Dev",
  hermes: "Hermes",
  openclaw: "OpenClaw",
  copilot: "GitHub Copilot",
  grok: "Grok",
  jcode: "Jcode"
};
var ALL_TUI_AGENTS = Object.keys(TUI_AGENT_DISPLAY_NAMES);

// src/shared/collections/listener-set.ts
function createListenerSet() {
  const listeners2 = /* @__PURE__ */ new Set();
  return {
    subscribe: (listener) => {
      listeners2.add(listener);
      return () => {
        listeners2.delete(listener);
      };
    },
    notify: () => {
      for (const listener of listeners2) {
        listener();
      }
    }
  };
}

// src/shared/agent-status/presentation/custom-agent-label-registry.ts
var customAcpLabels = /* @__PURE__ */ new Map();
var customCliLabels = /* @__PURE__ */ new Map();
var registeredStructuredLabels = /* @__PURE__ */ new Map();
var listeners = createListenerSet();
function resolveCustomAgentLabel(agentId) {
  return customAcpLabels.get(agentId) ?? customCliLabels.get(agentId) ?? registeredStructuredLabels.get(agentId) ?? null;
}
var subscribeCustomAgentLabels = listeners.subscribe;

// src/shared/agent-status/presentation/agent-type-label.ts
var WELL_KNOWN_LABELS = {
  ...TUI_AGENT_DISPLAY_NAMES,
  qodercli: "Qoder CLI",
  qoderclicn: "Qoder CLI China",
  dsb: "DeepSeek Build"
};
var SLUG_AGENT_PATTERN = /^[a-z][a-z0-9_-]*$/;
var UPPERCASE_TOKENS = /* @__PURE__ */ new Set(["acp", "ai", "cli", "glm", "mcp", "sdk"]);
function humanizeAgentSlug(slug) {
  const stripped = slug.startsWith("custom-") ? slug.slice("custom-".length) : slug;
  if (!stripped) {
    return "Agent";
  }
  if (Object.hasOwn(WELL_KNOWN_LABELS, stripped)) {
    return WELL_KNOWN_LABELS[stripped];
  }
  return stripped.split(/[-_]+/).filter(Boolean).map(
    (part) => UPPERCASE_TOKENS.has(part) ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)
  ).join(" ");
}
function formatAgentTypeLabel(agentType, fallbackLabel = "Agent") {
  if (!agentType || agentType === "unknown") {
    return fallbackLabel;
  }
  if (Object.hasOwn(WELL_KNOWN_LABELS, agentType)) {
    return WELL_KNOWN_LABELS[agentType];
  }
  const customLabel = resolveCustomAgentLabel(agentType);
  if (customLabel) {
    return customLabel;
  }
  return SLUG_AGENT_PATTERN.test(agentType) ? humanizeAgentSlug(agentType) : agentType;
}

// src/shared/locale-lowercase-index.ts
var SINGLE_QUOTES = String.raw`\u2018\u2019\u201a\u201b\u2032\u2035\u2039\u203a\uff07`;
var DOUBLE_QUOTES = String.raw`\u201c\u201d\u201e\u201f\u2033\u2036\u00ab\u00bb\uff02`;
var SINGLE_QUOTE = new RegExp(`[${SINGLE_QUOTES}]`, "g");
var DOUBLE_QUOTE = new RegExp(`[${DOUBLE_QUOTES}]`, "g");
var foldSearchVariants = (text) => text.replace(SINGLE_QUOTE, "'").replace(DOUBLE_QUOTE, '"').replaceAll("\u03C2", "\u03C3");
var foldTurkishI = (text) => text.replace(/[\u0130\u0131]/g, "i");
var foldDottedI = (text) => foldTurkishI(text).replace(/(?<=[Ii])\u0307/g, "");
var NEEDS_SEARCH_FOLD = new RegExp(
  String.raw`[${SINGLE_QUOTES}${DOUBLE_QUOTES}\u0130\u0131\u0307\u03a3\u03c2]`
);
function foldSearchText(text, mode = "turkish-i") {
  if (mode === "turkish-i" && !NEEDS_SEARCH_FOLD.test(text)) {
    return text.toLowerCase();
  }
  const variants = mode ? foldSearchVariants(text) : text;
  if (mode !== "turkish-i") {
    return variants.replace(
      /\u03a3|[IJ\u012e](?=\p{M})/gu,
      (letter) => letter === "\u03A3" ? "\u03C3" : letter.toLocaleLowerCase()
    ).toLocaleLowerCase();
  }
  return foldDottedI(variants).toLowerCase().replaceAll("\u03C2", "\u03C3");
}

// src/shared/text/utf8-byte-limits.ts
var MAX_UTF8_SCRATCH_BYTES = 1024 * 1024;
var utf8Encoder = new TextEncoder();
var utf8Scratch = new Uint8Array(0);

// src/shared/clipboard/clipboard-text.ts
var CLIPBOARD_TEXT_READ_MAX_BYTES = 16 * 1024 * 1024;
var CLIPBOARD_TEXT_WRITE_MAX_BYTES = 16 * 1024 * 1024;
var CLIPBOARD_TEXT_MEASURE_YIELD_CODE_UNITS = 256 * 1024;

// src/shared/file-listing/file-name-sort.ts
var fileNameCollator = new Intl.Collator("en", { numeric: true });

// src/shared/quick-open/quick-open-path-search.ts
var QUICK_OPEN_QUERY_MAX_BYTES = 2 * 1024;
var QUICK_OPEN_EXACT_PATH_SCORE = Number.MIN_SAFE_INTEGER;
var NON_ASCII = /[\u0080-\u{10ffff}]/u;
function composeQuickOpenText(text) {
  return NON_ASCII.test(text) ? text.normalize("NFC") : text;
}
function toComposedSearchQuery(query) {
  const lower = query.toLowerCase();
  return { lower, composed: NON_ASCII.test(lower) ? lower.normalize("NFC") : null };
}
function matchComposedSearchText(lowerText, query, match) {
  const plain = match(lowerText, query.lower);
  if (plain !== null || query.composed === null) {
    return plain;
  }
  const composedText = composeQuickOpenText(lowerText);
  return composedText === lowerText && query.composed === query.lower ? null : match(composedText, query.composed);
}
var includesOrNull = (text, query) => text.includes(query) ? true : null;
function includesComposedSearchText(lowerText, query) {
  return matchComposedSearchText(lowerText, query, includesOrNull) !== null;
}

// src/shared/file-access/wsl-paths.ts
var SLASH_CHAR_CODE = "/".charCodeAt(0);
var BACKSLASH_CHAR_CODE = "\\".charCodeAt(0);

// src/shared/file-access/cross-platform-path.ts
var SLASH_CHAR_CODE2 = "/".charCodeAt(0);
function isPosixAbsolutePath(value) {
  return value.startsWith("/") && !value.startsWith("//");
}
function getRuntimePathBasename(value, pathFlavor) {
  const backslashSeparates = pathFlavor ? pathFlavor === "windows" : !isPosixAbsolutePath(value);
  let end = value.length;
  while (end > 0) {
    const code = value.charCodeAt(end - 1);
    if (code !== SLASH_CHAR_CODE2 && (code !== 92 || !backslashSeparates)) {
      break;
    }
    end -= 1;
  }
  if (end === 0) {
    return "";
  }
  const slash = value.lastIndexOf("/", end - 1);
  const separator = backslashSeparates ? Math.max(slash, value.lastIndexOf("\\", end - 1)) : slash;
  return value.slice(separator + 1, end);
}

// src/shared/execution-host/execution-host.ts
var LOCAL_EXECUTION_HOST_ID = "local";
var LOCAL_PARSED_EXECUTION_HOST = Object.freeze({
  kind: "local",
  id: LOCAL_EXECUTION_HOST_ID
});

// src/shared/terminal/pty/lifecycle/pty-session-id-format.ts
var WORKTREE_ID_SEPARATOR = "::";

// src/shared/worktree/id.ts
var FOLDER_WORKSPACE_INSTANCE_SEPARATOR = "::workspace:";
var FOLDER_WORKSPACE_INSTANCE_SUFFIX = new RegExp(
  `${FOLDER_WORKSPACE_INSTANCE_SEPARATOR.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[0-9a-f-]{36}$`
);
function splitWorktreeId(worktreeId) {
  const separatorIdx = worktreeId.indexOf(WORKTREE_ID_SEPARATOR);
  if (separatorIdx === -1) {
    return null;
  }
  return {
    repoId: worktreeId.slice(0, separatorIdx),
    worktreePath: worktreeId.slice(separatorIdx + WORKTREE_ID_SEPARATOR.length)
  };
}

// src/shared/markdown/markdown-html-block.ts
var BLANK_LINE = /^[ \t\r]*$/;
var HTML_BLOCK_START = /^ {0,3}<((?:pre|script|style|textarea)(?=[\s>]|$)|\?|!\[CDATA\[|![a-z]|\/?[a-z])/i;
var HTML_COMMENT_START = /^ {0,3}<!--/;
var CLOSE_COMMENT = /-->/;
var CLOSE_PRE = /<\/pre>/i;
var CLOSE_SCRIPT = /<\/script>/i;
var CLOSE_STYLE = /<\/style>/i;
var CLOSE_TEXTAREA = /<\/textarea>/i;
var CLOSE_PI = /\?>/;
var CLOSE_CDATA = /\]\]>/;
var CLOSE_DECL = />/;
var HtmlBlockTracker = class {
  constructor(mode) {
    __publicField(this, "mode", mode);
    __publicField(this, "end");
  }
  get insideBlock() {
    return this.end !== void 0;
  }
  consume(rawLine, canOpen) {
    if (canOpen && (!this.end || this.mode === "plain" && this.end === BLANK_LINE)) {
      this.end = this.mode === "markdown" && HTML_COMMENT_START.test(rawLine) ? CLOSE_COMMENT : findHtmlBlockEnd(rawLine) ?? this.end;
    }
    const isHtmlBlock = this.end !== void 0;
    if (this.end?.test(rawLine)) {
      this.end = this.mode === "plain" && this.end !== BLANK_LINE ? BLANK_LINE : void 0;
    }
    return isHtmlBlock;
  }
};
function createHtmlBlockTracker(mode = "plain") {
  return new HtmlBlockTracker(mode);
}
function findHtmlBlockEnd(line) {
  const start = HTML_BLOCK_START.exec(line)?.[1].toLowerCase();
  switch (start) {
    case void 0:
      return void 0;
    case "pre":
      return CLOSE_PRE;
    case "script":
      return CLOSE_SCRIPT;
    case "style":
      return CLOSE_STYLE;
    case "textarea":
      return CLOSE_TEXTAREA;
    case "?":
      return CLOSE_PI;
    case "![cdata[":
      return CLOSE_CDATA;
    default:
      return start.startsWith("!") ? CLOSE_DECL : BLANK_LINE;
  }
}

// src/shared/markdown/markdown-fence-scanner.ts
var FENCE_LINE = /[ ]{0,3}(`{3,}|~{3,})/y;
function hasClosingFenceSuffix(content, start, end) {
  let sawWhitespace = false;
  for (let index = start; index < end; index += 1) {
    const character = content.charCodeAt(index);
    if (character === 32) {
      sawWhitespace = true;
      continue;
    }
    if ((character === 126 || character === 96) && !sawWhitespace) {
      continue;
    }
    return false;
  }
  return true;
}
function hasBacktick(content, start, end) {
  for (let index = start; index < end; index += 1) {
    if (content.charCodeAt(index) === 96) {
      return true;
    }
  }
  return false;
}
var MarkdownFenceTrackerImpl = class {
  constructor() {
    __publicField(this, "marker", "");
    __publicField(this, "length", 0);
    __publicField(this, "insideFence", false);
  }
  consume(line) {
    return this.consumeRange(line, 0, line.length);
  }
  consumeRange(content, lineStart, lineEnd) {
    FENCE_LINE.lastIndex = lineStart;
    const match = FENCE_LINE.exec(content);
    if (!match || match.index !== lineStart || match[0].length > lineEnd - lineStart) {
      return false;
    }
    const lineMarker = match[1][0];
    const lineLength = match[1].length;
    const suffixStart = lineStart + match[0].length;
    if (this.length > 0) {
      if (lineMarker !== this.marker || lineLength < this.length || !hasClosingFenceSuffix(content, suffixStart, lineEnd)) {
        return false;
      }
      this.marker = "";
      this.length = 0;
      this.insideFence = false;
      return true;
    }
    if (lineMarker === "`" && hasBacktick(content, suffixStart, lineEnd)) {
      return false;
    }
    this.marker = lineMarker;
    this.length = lineLength;
    this.insideFence = true;
    return true;
  }
};
function createMarkdownFenceTracker() {
  return new MarkdownFenceTrackerImpl();
}
var LINE_BREAK = /[\n\r]/g;
function findMarkdownLineEnd(content, start) {
  LINE_BREAK.lastIndex = start;
  return LINE_BREAK.exec(content)?.index ?? content.length;
}
function skipMarkdownLineBreak(content, lineEnd) {
  if (content.charCodeAt(lineEnd) === 13 && content.charCodeAt(lineEnd + 1) === 10) {
    return lineEnd + 2;
  }
  return lineEnd < content.length ? lineEnd + 1 : lineEnd;
}
function forEachMarkdownLine(content, visit) {
  let lineStart = 0;
  for (; ; ) {
    const lineEnd = findMarkdownLineEnd(content, lineStart);
    const nextLineStart = skipMarkdownLineBreak(content, lineEnd);
    visit(lineStart, lineEnd, nextLineStart);
    if (lineEnd >= content.length) {
      return;
    }
    lineStart = nextLineStart;
  }
}
function getMarkdownFenceRanges(content) {
  const ranges = [];
  const tracker = createMarkdownFenceTracker();
  let openStart = -1;
  forEachMarkdownLine(content, (lineStart, lineEnd, nextLineStart) => {
    const wasInside = tracker.insideFence;
    const isFenceLine = tracker.consumeRange(content, lineStart, lineEnd);
    if (!wasInside && isFenceLine) {
      openStart = lineStart;
    } else if (wasInside && !tracker.insideFence) {
      ranges.push([openStart, nextLineStart]);
      openStart = -1;
    }
  });
  if (openStart !== -1) {
    ranges.push([openStart, content.length]);
  }
  return ranges;
}
function createMarkdownFenceRangeCursor(ranges) {
  let cursor = 0;
  return (index) => {
    while (cursor < ranges.length && index >= ranges[cursor][1]) {
      cursor += 1;
    }
    return cursor < ranges.length && index >= ranges[cursor][0];
  };
}

// src/shared/markdown/markdown-code-span-scanner.ts
var INDENTED_CODE = /^(?: {4}| {0,3}\t)/;
var HTML_BLOCK_TAG = "address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|meta|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul";
var HEADING_OR_BREAK = "#{1,6}(?:\\s|$)|(?:-[\\t ]*){3,}$|(?:_[ \\t]*){3,}$|(?:\\*[ \\t]*){3,}$";
var HTML_BLOCK_START2 = [
  `</?(?:${HTML_BLOCK_TAG})(?: +|/?>|$)`,
  "<(?:script|pre|style|textarea|!--)"
  // a declaration or PI does not interrupt
].join("|");
var HEADING_OR_BREAK_LINE = new RegExp(`^ {0,3}(?:${HEADING_OR_BREAK})`);
var SINGLE_LINE_BLOCK = new RegExp(`^ {0,3}(?:${HEADING_OR_BREAK}|(?:=+|-+)[ \\t]*$)`);
var LEAF_BLOCK_START = new RegExp(
  `^ {0,3}(?:(?:[*+-]|\\d{1,9}[.)])(?:[ \\t]|$)|${HTML_BLOCK_START2})`,
  "i"
);
var PARAGRAPH_OR_TABLE_BREAK = new RegExp(
  `^ {0,3}(?:${HEADING_OR_BREAK}|(?:[*+-]|1[.)])[ \\t]|${HTML_BLOCK_START2})`,
  "i"
);

// src/shared/markdown/markdown-glob-stars.ts
var GLOB_DOUBLE_STAR_PATTERN = String.raw`\*\*(?<=[/\\]\*\*)(?=[/\\]|\.\w)`;
var QUOTED_PATH = /(["'])!?((?! )(?=(?:[^\s"'*]| )*\*)[\p{L}\p{M}\p{N}_.,{}@~$/?*[\] -]+)(?<! )(?=\1)/gu;
function replaceQuotedGlobs(text, hold) {
  if (!text.includes("*") || !(text.includes('"') || text.includes("'"))) {
    return text;
  }
  let lastGlobEnd = -1;
  return text.replace(QUOTED_PATH, (whole, quote, path, at) => {
    if (at === lastGlobEnd) {
      return whole;
    }
    if (path.includes(" ") && (/[\p{L}\p{N}]/u.test(text[at - 1] ?? "") || /(?:^| )(?:[*_]+[^\s*_/.]|(?=[*_])\S*[^\s*_/][*_]+(?: |$))/.test(path))) {
      return whole;
    }
    if (at > 0 && /^(?:[*_].*[*_]$|\*{1,2}\.)/.test(path) && !/[\s,=+[]/.test(text[at - 1])) {
      const open = text.lastIndexOf(quote, at - 1);
      if (open > lastGlobEnd && (text[at - 1] !== "(" || /[*_]/.test(text[open - 1])) && (open === 0 || /[\s*_([{]/.test(text[open - 1])) && !/^[\s,)\]}]|^:$/.test(text.slice(open + 1, at))) {
        return whole;
      }
    }
    if (/[^/]\*\*|\*\*(?!\/|$|\.[\p{L}\p{N}_])/u.test(path)) {
      return whole;
    }
    if (!/(?:^|\/)\*{1,2}\/.|\/\*{1,2}$|(?:^|\/)\*{1,2}\.[\p{L}\p{M}\p{N}_.,{}-]+$/u.test(path)) {
      return whole;
    }
    lastGlobEnd = at + whole.length;
    return hold(whole);
  });
}
function maskQuotedGlobMarks(text) {
  return replaceQuotedGlobs(text, (glob) => glob.replace(/[*_]/g, "x"));
}

// src/shared/text/html-entities.ts
function namedEntities(data) {
  return new Map(
    data.split(" ").map((entry) => [entry.slice(0, -1), entry.slice(-1)])
  );
}
var NAMED_HTML_ENTITIES = namedEntities(
  `amp& lt< gt> quot" apos' nbsp\xA0 ndash\u2013 mdash\u2014 hellip\u2026 lsquo\u2018 rsquo\u2019 sbquo\u201A ldquo\u201C rdquo\u201D bdquo\u201E laquo\xAB raquo\xBB lsaquo\u2039 rsaquo\u203A middot\xB7 bull\u2022 copy\xA9 reg\xAE trade\u2122 times\xD7 deg\xB0 euro\u20AC pound\xA3 yen\xA5 cent\xA2 sect\xA7 para\xB6 rarr\u2192 larr\u2190 rArr\u21D2 lArr\u21D0 Rarr\u21A0 Larr\u219E Lt\u226A Gt\u226B`
);
var MARKDOWN_NAMES = namedEntities(
  [
    'excl! QUOT" num# dollar$ percnt% AMP& lpar( rpar) ast* midast* plus+ comma, period. sol/',
    "colon: semi; LT< equals= GT> quest? commat@ lbrack[ lsqb[ bsol\\ rbrack] rsqb] Hat^ UnderBar_",
    "lowbar_ DiacriticalGrave` grave` lbrace{ lcub{ VerticalLine| verbar| vert| rbrace} rcub}",
    "NonBreakingSpace\xA0 iexcl\xA1 curren\xA4 brvbar\xA6 Dot\xA8 DoubleDot\xA8 die\xA8 uml\xA8 COPY\xA9 ordf\xAA not\xAC",
    "shy\xAD REG\xAE circledR\xAE macr\xAF strns\xAF PlusMinus\xB1 plusmn\xB1 pm\xB1 sup2\xB2 sup3\xB3 DiacriticalAcute\xB4",
    "acute\xB4 micro\xB5 CenterDot\xB7 centerdot\xB7 Cedilla\xB8 cedil\xB8 sup1\xB9 ordm\xBA frac14\xBC frac12\xBD half\xBD frac34\xBE",
    "iquest\xBF Agrave\xC0 Aacute\xC1 Acirc\xC2 Atilde\xC3 Auml\xC4 Aring\xC5 angst\xC5 AElig\xC6 Ccedil\xC7 Egrave\xC8 Eacute\xC9",
    "Ecirc\xCA Euml\xCB Igrave\xCC Iacute\xCD Icirc\xCE Iuml\xCF ETH\xD0 Ntilde\xD1 Ograve\xD2 Oacute\xD3 Ocirc\xD4 Otilde\xD5 Ouml\xD6",
    "Oslash\xD8 Ugrave\xD9 Uacute\xDA Ucirc\xDB Uuml\xDC Yacute\xDD THORN\xDE szlig\xDF agrave\xE0 aacute\xE1 acirc\xE2 atilde\xE3",
    "auml\xE4 aring\xE5 aelig\xE6 ccedil\xE7 egrave\xE8 eacute\xE9 ecirc\xEA euml\xEB igrave\xEC iacute\xED icirc\xEE iuml\xEF eth\xF0",
    "ntilde\xF1 ograve\xF2 oacute\xF3 ocirc\xF4 otilde\xF5 ouml\xF6 div\xF7 divide\xF7 oslash\xF8 ugrave\xF9 uacute\xFA ucirc\xFB uuml\xFC",
    "yacute\xFD thorn\xFE yuml\xFF",
    "Alpha\u0391 Beta\u0392 Gamma\u0393 Delta\u0394 Epsilon\u0395 Zeta\u0396 Eta\u0397 Theta\u0398 Iota\u0399 Kappa\u039A Lambda\u039B Mu\u039C Nu\u039D Xi\u039E",
    "Omicron\u039F Pi\u03A0 Rho\u03A1 Sigma\u03A3 Tau\u03A4 Upsilon\u03A5 Phi\u03A6 Chi\u03A7 Psi\u03A8 Omega\u03A9 alpha\u03B1 beta\u03B2 gamma\u03B3 delta\u03B4",
    "epsilon\u03B5 zeta\u03B6 eta\u03B7 theta\u03B8 iota\u03B9 kappa\u03BA lambda\u03BB mu\u03BC nu\u03BD xi\u03BE omicron\u03BF pi\u03C0 rho\u03C1 sigmaf\u03C2 sigma\u03C3",
    "tau\u03C4 upsilon\u03C5 phi\u03C6 chi\u03C7 psi\u03C8 omega\u03C9 thetasym\u03D1 upsih\u03D2 piv\u03D6",
    "OElig\u0152 oelig\u0153 Scaron\u0160 scaron\u0161 Yuml\u0178 fnof\u0192 circ\u02C6 tilde\u02DC ensp\u2002 emsp\u2003 thinsp\u2009",
    "zwnj\u200C zwj\u200D lrm\u200E rlm\u200F dagger\u2020 Dagger\u2021 permil\u2030 prime\u2032 Prime\u2033 oline\u203E frasl\u2044",
    "image\u2111 weierp\u2118 real\u211C alefsym\u2135 uarr\u2191 darr\u2193 harr\u2194 crarr\u21B5 uArr\u21D1 dArr\u21D3 hArr\u21D4 forall\u2200 part\u2202 exist\u2203",
    "empty\u2205 nabla\u2207 isin\u2208 notin\u2209 ni\u220B prod\u220F sum\u2211 minus\u2212 lowast\u2217 radic\u221A prop\u221D infin\u221E ang\u2220 and\u2227 or\u2228",
    "cap\u2229 cup\u222A int\u222B there4\u2234 sim\u223C cong\u2245 asymp\u2248 ne\u2260 equiv\u2261 le\u2264 ge\u2265 sub\u2282 sup\u2283 nsub\u2284 sube\u2286 supe\u2287 oplus\u2295",
    "otimes\u2297 perp\u22A5 sdot\u22C5 lceil\u2308 rceil\u2309 lfloor\u230A rfloor\u230B loz\u25CA spades\u2660 clubs\u2663 hearts\u2665 diams\u2666 lang\u27E8",
    "rang\u27E9",
    "check\u2713 checkmark\u2713 cross\u2717 malt\u2720 maltese\u2720 sext\u2736 VerticalSeparator\u2758 lbbrk\u2772 rbbrk\u2773"
  ].join(" ")
);
var WIN1252_REPLACEMENTS = "\u20AC\x81\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\x8D\u017D\x8F\x90\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\x9D\u017E\u0178";
function decodeMarkdownEntity(entity) {
  return decodeHtmlEntity(entity, true);
}
function decodeHtmlEntity(entity, strict) {
  const body = entity.slice(1, -1);
  if (body[0] !== "#") {
    return NAMED_HTML_ENTITIES.get(body) ?? (strict ? MARKDOWN_NAMES.get(body) : NAMED_HTML_ENTITIES.get(body.toLowerCase()) ?? MARKDOWN_NAMES.get(body)) ?? entity;
  }
  const c = Number(`0${body.slice(1)}`);
  if (strict && c >= 57344 && c <= 63743) {
    return entity;
  }
  if (c === 0 || c > 1114111 || c >= 55296 && c <= 57343 || strict && (c <= 8 || c === 11 || c >= 14 && c <= 31 || c >= 127 && c <= 159 || c >= 64976 && c <= 65007 || (c & 65535) >= 65534)) {
    return "\uFFFD";
  }
  return !strict && c >= 128 && c <= 159 ? WIN1252_REPLACEMENTS[c - 128] : String.fromCodePoint(c);
}

// src/shared/text/surrogate-safe-text-slice.ts
function isHighSurrogate(code) {
  return code >= 55296 && code <= 56319;
}
function isLowSurrogate(code) {
  return code >= 56320 && code <= 57343;
}

// src/shared/markdown/markdown-plain-delimiters.ts
var PUNCTUATION = /[\p{P}\p{S}]/u;
var CJK = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u;
var WHITESPACE = /\s/;
var ASCII_ALNUM = /[A-Za-z0-9]/;
var WORD_CHAR = /\w/;
function isEscapedAt(text, index) {
  let start = index;
  while (start > 0 && text[start - 1] === "\\") {
    start -= 1;
  }
  return (index - start) % 2 === 1;
}
function indexCodeSpans(text, allOpeners = false) {
  const spans = /* @__PURE__ */ new Map();
  if (!text.includes("`")) {
    return spans;
  }
  const runsByLength = /* @__PURE__ */ new Map();
  const runs = [];
  for (let i = 0; i < text.length; ) {
    if (text[i] !== "`") {
      i += 1;
      continue;
    }
    const start = i;
    while (i < text.length && text[i] === "`") {
      i += 1;
    }
    const length = i - start;
    runs.push({ start, length, escaped: isEscapedAt(text, start) });
    const list = runsByLength.get(length) ?? [];
    if (list.length === 0) {
      runsByLength.set(length, list);
    }
    list.push(start);
  }
  const cursorByLength = /* @__PURE__ */ new Map();
  const comments = !allOpeners && text.includes("<!--");
  let minStart = 0;
  for (const { start, length, escaped } of runs) {
    const openStart = escaped ? start + 1 : start;
    const openLength = start + length - openStart;
    const list = openStart >= minStart && openLength > 0 ? runsByLength.get(openLength) : void 0;
    if (!list) {
      continue;
    }
    let cursor = cursorByLength.get(openLength) ?? 0;
    while (cursor < list.length && list[cursor] <= start) {
      cursor += 1;
    }
    cursorByLength.set(openLength, cursor);
    if (cursor < list.length) {
      const closeEnd = list[cursor] + openLength;
      spans.set(openStart, closeEnd);
      if (!allOpeners && !comments) {
        minStart = closeEnd;
      }
    }
  }
  return comments ? outsideComments(text, spans) : spans;
}
function outsideComments(text, spans) {
  const lastCommentClose = text.lastIndexOf("-->");
  let commentAt = lastCommentClose === -1 ? -1 : text.indexOf("<!--");
  let minStart = 0;
  const visible = /* @__PURE__ */ new Map();
  for (const [openStart, closeEnd] of spans) {
    while (commentAt !== -1 && commentAt < openStart) {
      if (commentAt >= minStart && !isEscapedAt(text, commentAt)) {
        minStart = Math.max(minStart, findHtmlCommentEnd(text, commentAt, lastCommentClose));
      }
      commentAt = text.indexOf("<!--", Math.max(commentAt + 4, minStart));
    }
    if (openStart >= minStart) {
      visible.set(openStart, closeEnd);
      minStart = closeEnd;
    }
  }
  return visible;
}
function foldedProseSpans(text, spans, marker) {
  if (!spans.size || !text.includes(marker)) {
    return spans;
  }
  const rowBreak = /\|\s*\|/y;
  let nextStart = text.length;
  let nextFence = text.length;
  let limit = text.length;
  let filtered;
  for (let i = text.length - 1; i >= 0; i--) {
    if (text.startsWith("~~~", i) && (!i || /\s/.test(text[i - 1]))) {
      nextFence = i;
      limit = Math.min(limit, nextStart);
    } else if (text[i] === marker && !isEscapedAt(text, i) && (marker === "[" || execAt(rowBreak, text, i))) {
      nextStart = i;
    } else if (marker === "[" && text[i] === ")" && !isEscapedAt(text, i)) {
      limit = Math.min(limit, nextFence);
    } else if (text[i] === "`" && (spans.get(i) ?? 0) > limit) {
      filtered ?? (filtered = new Map(spans));
      filtered.delete(i);
    }
  }
  const candidates = filtered ?? spans;
  return text.includes("<!--") ? outsideComments(text, candidates) : candidates;
}
function adjacentChar(text, index, dir) {
  if (dir === -1 ? index <= 0 : index >= text.length) {
    return "";
  }
  const hi = dir === -1 ? index - 2 : index;
  const wide = hi >= 0 && hi + 1 < text.length && isHighSurrogate(text.charCodeAt(hi)) && isLowSurrogate(text.charCodeAt(hi + 1));
  const step = wide ? 2 : 1;
  return dir === -1 ? text.slice(index - step, index) : text.slice(index, index + step);
}
function findDunderEnd(text, start) {
  if (start > 0 && WORD_CHAR.test(text[start - 1])) {
    return -1;
  }
  for (let i = start + 2; i < text.length; i += 1) {
    if (ASCII_ALNUM.test(text[i]) || text[i] === "_" && i > start + 2 && ASCII_ALNUM.test(text[i + 1] ?? "")) {
      continue;
    }
    if (text[i] !== "_" || text[i + 1] !== "_" || i <= start + 2) {
      return -1;
    }
    const end = i + 2;
    if (WORD_CHAR.test(text[end] ?? "")) {
      return -1;
    }
    return /^[A-Z][a-z]+$/.test(text.slice(start + 2, i)) ? -1 : end;
  }
  return -1;
}
function classifyDelimiter(text, start, end, char) {
  const count = end - start;
  const prev = adjacentChar(text, start, -1);
  const next = adjacentChar(text, end, 1);
  const prevIsSpace = !prev || WHITESPACE.test(prev);
  const nextIsSpace = !next || WHITESPACE.test(next);
  const prevIsPunct = PUNCTUATION.test(prev);
  const nextIsPunct = PUNCTUATION.test(next);
  const left = !nextIsSpace && (!nextIsPunct || prevIsSpace || prevIsPunct || CJK.test(prev));
  const right = !prevIsSpace && (!prevIsPunct || nextIsSpace || nextIsPunct || CJK.test(next));
  let canOpen = left;
  let canClose = right;
  if (char === "~" && count !== 2) {
    return null;
  }
  if (char === "_") {
    canOpen = left && !WORD_CHAR.test(prev) && (!right || prevIsPunct);
    canClose = right && !WORD_CHAR.test(next) && (!left || nextIsPunct);
  } else if (char === "*") {
    const nextIsExt = next === "." && end + 1 < text.length && WORD_CHAR.test(text[end + 1]);
    if ((prev === "/" || prev === "\\") && (next === "/" || next === "\\" || nextIsExt) || ASCII_ALNUM.test(prev) && ASCII_ALNUM.test(next) && (count === 1 || /\d/.test(prev) || /\d/.test(next))) {
      return null;
    }
  }
  return canOpen || canClose ? { start, char, count, origCount: count, canOpen, canClose } : null;
}
function matchDelimiters(tokens, boundary) {
  let spanEnd = 0;
  const openers = [];
  const openersBottom = /* @__PURE__ */ new Map();
  for (let closerIdx = 0; closerIdx < tokens.length; closerIdx += 1) {
    const closer = tokens[closerIdx];
    if (typeof closer === "string") {
      continue;
    }
    while (closer.canClose && closer.count > 0) {
      const strong = closer.char !== "~" && closer.count === 2 ? findOpener(openers, closer, closerIdx, openersBottom, true) : -1;
      const slot = strong !== -1 ? strong : findOpener(openers, closer, closerIdx, openersBottom, false);
      if (slot === -1) {
        break;
      }
      const opener = openers[slot].token;
      if (boundary !== void 0 && opener.start < boundary && closer.start >= boundary) {
        spanEnd = closer.start + closer.origCount;
      }
      if (closer.literal && opener.start < closer.literal.start) {
        for (const entity of closer.literal.entities) {
          tokens[entity.index] = entity.value;
        }
        closer.literal.entities.length = 0;
      }
      const used = opener.count >= 2 && closer.count >= 2 ? 2 : 1;
      opener.count -= used;
      closer.count -= used;
      openers.length = opener.count === 0 ? slot : slot + 1;
    }
    if (closer.count > 0 && closer.canOpen) {
      openers.push({ tokenIndex: closerIdx, token: closer });
    }
  }
  return spanEnd;
}
function resolveDelimiters(tokens) {
  matchDelimiters(tokens);
  return tokens.map((t) => typeof t === "string" ? t : t.count > 0 ? t.char.repeat(t.count) : "").join("");
}
function findOpener(openers, closer, closerIdx, bottoms, strong) {
  const key = `${closer.char}:${strong ? 1 : 0}:${closer.origCount % 3}:${closer.canOpen ? 1 : 0}`;
  const bottom = bottoms.get(key) ?? -1;
  for (let slot = openers.length - 1; slot >= 0; slot -= 1) {
    const { tokenIndex, token: opener } = openers[slot];
    if (tokenIndex <= bottom) {
      break;
    }
    if (opener.char !== closer.char || opener.count === 0 || closer.char === "~" && (opener.count !== 2 || closer.count !== 2) || strong && opener.count < 2 || closer.char !== "~" && (opener.canClose || closer.canOpen) && closer.origCount % 3 !== 0 && (opener.origCount + closer.origCount) % 3 === 0) {
      continue;
    }
    return slot;
  }
  bottoms.set(key, closerIdx - 1);
  return -1;
}
var BR_TAG = /<br\s*\/?>/iy;
var AUTOLINK = /<((?:[a-z][a-z0-9+.-]{1,31}:\/\/|mailto:)[^\s<>]+)>/iy;
var SLACK_LABELED_LINK = /<(?:https?:\/\/|mailto:)[^\s<>|]+\|([^<>]+)>/iy;
var HTML_ENTITY = /&(?:#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{0,31});/iy;
function execAt(regex, text, index) {
  regex.lastIndex = index;
  return regex.exec(text);
}
function findHtmlCommentEnd(text, start, lastClose) {
  if (text.startsWith("<!-->", start)) {
    return start + 5;
  }
  if (text.startsWith("<!--->", start)) {
    return start + 6;
  }
  if (start + 4 > lastClose) {
    return -1;
  }
  const close = text.indexOf("-->", start + 4);
  return close === -1 ? -1 : close + 3;
}
function matchAngleToken(text, index, lastCommentClose) {
  if (text[index] === "&") {
    const entity = execAt(HTML_ENTITY, text, index);
    return entity ? { replacement: decodeMarkdownEntity(entity[0]), end: index + entity[0].length } : null;
  }
  if (text.startsWith("<!--", index)) {
    const end = findHtmlCommentEnd(text, index, lastCommentClose);
    if (end !== -1) {
      return { replacement: "", end };
    }
  }
  const slack = execAt(SLACK_LABELED_LINK, text, index);
  const match = slack ?? execAt(BR_TAG, text, index) ?? execAt(AUTOLINK, text, index);
  if (!match) {
    return null;
  }
  return {
    replacement: match[1]?.trim() ?? " ",
    slackLabel: Boolean(slack),
    end: index + match[0].length
  };
}

// src/shared/markdown/markdown-plain-inline.ts
var ESCAPABLE_ASCII_PUNCT = new Set("\\`*_{}[]()#+-.!~|<>$%&".split(""));
var WHITESPACE2 = /\s/;
var ASCII_ALNUM2 = /[A-Za-z0-9]/;
var BARE_URL = /https?:\/\/[^\s<>()[\]]*/iy;
var URL_END = /[\s<>]/;
var URL_PARAMETERS = /[?=#]/;
var WINDOWS_PATH = /(?:[A-Za-z]:\\|\\\\[A-Za-z0-9._-]+\\)[^\s<>()]*/y;
var TRUNCATED_URL_TAIL = /^(?:https?:\/\/|mailto:)[^\s)]*$/i;
var FLATTENED_FENCE_LANG = /([a-z][a-z0-9_+.#-]{0,23})(?:\s+|$)/iy;
var KNOWN_FENCE_LANGUAGES = new Set(
  "astro bash c cmake console cpp cs csharp css csv dart diff dockerfile elixir env fish go graphql hcl html http ini java javascript js json jsonc jsx kotlin latex log lua make makefile markdown md mermaid nix objc output perl php plaintext powershell prisma proto protobuf ps1 py python r rb regex rs ruby rust scala scss sh shell solidity sql svelte swift terraform tex text toml ts tsx txt typescript vue xml yaml yml zig zsh".split(
    " "
  )
);
var closeIndexOf = (rawClose) => rawClose < 0 ? ~rawClose : rawClose;
function scanRunEnd(text, start, ch) {
  let end = start;
  while (end < text.length && text[end] === ch) {
    end += 1;
  }
  return end;
}
function literalAt(text, index, prevCh) {
  const ch = text[index];
  const startsWindowsPath = ch === "\\" && text[index + 1] === "\\" && (!prevCh || /[\s(*_~"'[=,:]/.test(prevCh)) || text[index + 1] === ":" && text[index + 2] === "\\" && !ASCII_ALNUM2.test(prevCh);
  if (startsWindowsPath) {
    return trimTrailingEmphasisMarks(execAt(WINDOWS_PATH, text, index)?.[0] ?? "");
  }
  if ((ch === "h" || ch === "H") && !ASCII_ALNUM2.test(prevCh)) {
    return trimTrailingEmphasisMarks(execAt(BARE_URL, text, index)?.[0] ?? "");
  }
  return "";
}
function literalTailEnd(text, start) {
  if (text[start] !== "[" && text[start] !== "(") {
    return start;
  }
  let parens = 0;
  let brackets = 0;
  let end = start;
  for (; end < text.length; end += 1) {
    const ch = text[end];
    if (URL_END.test(ch) || ch === ")" && !parens || ch === "]" && !brackets) {
      break;
    }
    parens += ch === "(" ? 1 : ch === ")" ? -1 : 0;
    brackets += ch === "[" ? 1 : ch === "]" ? -1 : 0;
  }
  return end;
}
function decodeSlackLabel(label) {
  if (!label.includes("&")) {
    return label;
  }
  const code = indexCodeSpans(label);
  const parts = [];
  let start = 0;
  for (let i = 0; i < label.length; ) {
    const literal = literalAt(label, i, label[i - 1] ?? "");
    if (literal) {
      i = literalTailEnd(label, i + literal.length);
      continue;
    }
    const entity = label[i] === "&" ? matchAngleToken(label, i, -1) : null;
    if (entity) {
      parts.push(label.slice(start, i), entity.replacement);
      i = entity.end;
      start = i;
    } else {
      i = code.get(i) ?? i + (label[i] === "\\" ? 2 : 1);
    }
  }
  return parts.join("") + label.slice(start);
}
function codeSpanText(code, fenceLength) {
  if (fenceLength >= 3) {
    return code.endsWith(" ") ? stripFenceLang(code) : code.trim();
  }
  return code[0] === " " && code.at(-1) === " " && /[^ ]/.test(code) ? code.slice(1, -1) : code;
}
function keepsUnclosedBackticks(runLength, prevCh, next) {
  return runLength !== 1 || prevCh !== "" && !/[\s(]/.test(prevCh) || !next || WHITESPACE2.test(next);
}
function linkEndOf(text, openBracket, rawClose, { closeBracket, parenMeta }, lastStopIndex, refDefs) {
  const labelClose = closeIndexOf(rawClose);
  const nextCh = text[labelClose + 1];
  if (nextCh === "(") {
    const meta = parenMeta.get(labelClose + 1);
    if (meta) {
      return meta.angle || meta.afterSpace === -1 || `"'(`.includes(text[meta.afterSpace]) ? meta.close + 1 : -1;
    }
    const isCutOffUrl = labelClose + 2 > lastStopIndex && TRUNCATED_URL_TAIL.test(text.slice(labelClose + 2));
    return isCutOffUrl ? text.length : -1;
  }
  if (!refDefs?.size || nextCh !== "[") {
    return -1;
  }
  const refClose = closeBracket.get(labelClose + 1);
  if (refClose === void 0 || refClose < 0) {
    return -1;
  }
  const reusesLabel = refClose === labelClose + 2;
  if (reusesLabel && rawClose < 0) {
    return -1;
  }
  const refText = reusesLabel ? text.slice(openBracket + 1, labelClose) : text.slice(labelClose + 2, refClose);
  return refDefs.has(refText.trim().toLowerCase()) ? refClose + 1 : -1;
}
function headingMarkEnd(text, index) {
  const hashEnd = scanRunEnd(text, index, "#");
  const count = hashEnd - index;
  if (count < 2 || count > 6 || hashEnd >= text.length || !WHITESPACE2.test(text[hashEnd])) {
    return -1;
  }
  let end = hashEnd + 1;
  while (end < text.length && WHITESPACE2.test(text[end])) {
    end += 1;
  }
  return end;
}
function stripInlineMarkdown(source, refDefs, depth = 0) {
  return source ? resolveDelimiters(inlineTokens(source, refDefs, depth)) : "";
}
function inlineTokens(source, refDefs, depth = 0, spans) {
  const text = source.includes("\n") ? source.split("\n").join(" ") : source;
  const codeSpans = spans ?? indexCodeSpans(text);
  const lastCommentClose = text.includes("<!--") ? text.lastIndexOf("-->") : -1;
  const links = precomputeLinks(text, source, codeSpans, Boolean(refDefs?.size));
  const { closeBracket } = links;
  let lastStopIndex = closeBracket.size > 0 ? text.lastIndexOf(")") : -1;
  for (let i = text.length - 1; closeBracket.size > 0 && i > lastStopIndex; i -= 1) {
    if (WHITESPACE2.test(text[i])) {
      lastStopIndex = i;
      break;
    }
  }
  const markup = maskQuotedGlobMarks(source);
  const tokens = [];
  let literalStart = 0;
  let literalEnd = 0;
  let inQuery = false;
  let pending;
  function pushAngle(index) {
    if (text[index] === "&" && index < literalEnd && !pending) {
      return index;
    }
    const angle = matchAngleToken(text, index, lastCommentClose);
    if (!angle) {
      return index;
    }
    if (pending && index < literalEnd) {
      if (!inQuery || angle.replacement !== "&" || angle.end >= literalEnd && text[index - 1] !== ";") {
        pending.entities.push({ index: tokens.length, value: angle.replacement });
      }
      tokens.push(text.slice(index, angle.end));
    } else {
      tokens.push(angle.slackLabel ? decodeSlackLabel(angle.replacement) : angle.replacement);
    }
    return angle.end;
  }
  function pushDelimiter(index, ch) {
    const runEnd = scanRunEnd(text, index, ch);
    if (ch === "_" && runEnd - index === 2) {
      const dunderEnd = findDunderEnd(text, index);
      if (dunderEnd !== -1) {
        tokens.push(text.slice(index, dunderEnd));
        return dunderEnd;
      }
    }
    const marker = classifyDelimiter(text, index, runEnd, ch);
    if (marker?.canClose && index < literalEnd) {
      if (text[runEnd] === "(" && text[index - 1] !== "=") {
        inQuery = false;
      }
      pending ?? (pending = { start: literalStart, entities: [] });
      pending.entities.length = 0;
      marker.literal = pending;
    }
    tokens.push(marker ?? text.slice(index, runEnd));
    return runEnd;
  }
  for (let index = 0; index < text.length; ) {
    const ch = text[index];
    const prevCh = text[index - 1] ?? "";
    const literal = literalAt(text, index, prevCh);
    if (literal) {
      tokens.push(literal);
      pending = void 0;
      index += literal.length;
      if (index >= literalEnd) {
        literalStart = index - literal.length;
        literalEnd = literalTailEnd(text, index);
        inQuery = false;
      }
      inQuery || (inQuery = index < literalEnd && URL_PARAMETERS.test(literal));
      continue;
    }
    if (ch === "\\" && index + 1 < text.length && ESCAPABLE_ASCII_PUNCT.has(text[index + 1])) {
      tokens.push(text[index + 1]);
      index += 2;
      continue;
    }
    if (ch === "`") {
      const runEnd = scanRunEnd(text, index, "`");
      const runLen = runEnd - index;
      const spanEnd = codeSpans.get(index);
      if (spanEnd !== void 0) {
        tokens.push(codeSpanText(text.slice(runEnd, spanEnd - runLen), runLen));
        index = spanEnd;
        continue;
      }
      if (runLen >= 3) {
        tokens.push(stripFenceLang(text.slice(runEnd)));
        break;
      }
      if (keepsUnclosedBackticks(runLen, prevCh, text[runEnd] ?? "")) {
        tokens.push(text.slice(index, runEnd));
      }
      index = runEnd;
      continue;
    }
    if (ch === "!" && text[index + 1] === "[" || ch === "[") {
      const openBracket = ch === "!" ? index + 1 : index;
      const rawClose = closeBracket.get(openBracket);
      if (rawClose !== void 0) {
        const linkEnd = linkEndOf(text, openBracket, rawClose, links, lastStopIndex, refDefs);
        if (linkEnd !== -1) {
          const labelClose = closeIndexOf(rawClose);
          tokens.push(
            depth < 8 ? stripInlineMarkdown(source.slice(openBracket + 1, labelClose), refDefs, depth + 1) : text.slice(openBracket + 1, labelClose)
          );
          index = linkEnd;
          continue;
        }
      }
    }
    if (index < literalEnd && URL_PARAMETERS.test(ch)) {
      inQuery = true;
    }
    if (ch === "<" || ch === "&") {
      const end = pushAngle(index);
      if (end !== index) {
        index = end;
        continue;
      }
    }
    if (ch === "#" && prevCh && WHITESPACE2.test(prevCh)) {
      const headingEnd = headingMarkEnd(text, index);
      if (headingEnd !== -1) {
        index = headingEnd;
        continue;
      }
    }
    if ((ch === "*" || ch === "_" || ch === "~") && markup[index] === ch) {
      index = pushDelimiter(index, ch);
      continue;
    }
    tokens.push(ch);
    index += 1;
  }
  return tokens;
}
function trimTrailingEmphasisMarks(value) {
  let end = value.length;
  while (end > 0 && `,.;:!?'"]`.includes(value[end - 1])) {
    end -= 1;
  }
  const punctStart = end;
  while (end > 0 && "*_~".includes(value[end - 1])) {
    end -= 1;
  }
  return end < punctStart ? value.slice(0, end) : value;
}
function precomputeLinks(text, source, codeSpans, hasRef) {
  const closeBracket = /* @__PURE__ */ new Map();
  const parenMeta = /* @__PURE__ */ new Map();
  if (!text.includes("[") || !text.includes("(") && !hasRef) {
    return { closeBracket, parenMeta };
  }
  const bracketStack = [];
  const parenStack = [];
  let labelClose = -1;
  for (let index = 0; index < text.length; ) {
    const ch = text[index];
    const topParen = parenStack.at(-1);
    if (topParen && ch !== ")" && !WHITESPACE2.test(ch)) {
      topParen.content = true;
      if (topParen.space !== -1 && topParen.afterSpace === -1) {
        topParen.afterSpace = index;
      }
    }
    const spanEnd = ch === "\\" && index + 1 < text.length ? index + 2 : codeSpans.get(index);
    if (spanEnd !== void 0) {
      index = spanEnd;
      continue;
    }
    if (ch === "[") {
      const parent = bracketStack.at(-1);
      if (parent) {
        parent.flat = false;
      }
      bracketStack.push({ open: index, flat: true });
    } else if (ch === "]") {
      const frame = bracketStack.pop();
      if (frame) {
        closeBracket.set(frame.open, frame.flat ? index : ~index);
        labelClose = index;
      }
    } else if (ch === "(") {
      if (labelClose === index - 1 && text[index + 1] === "<") {
        let j = index + 2;
        while (j < text.length && text[j] !== ">" && text[j] !== "<" && source[j] !== "\n") {
          j += 1;
        }
        const close = text[j] === ">" ? scanRunEnd(text, j + 1, " ") : -1;
        if (close !== -1 && text[close] === ")") {
          parenMeta.set(index, { close, afterSpace: -1, angle: true });
          index = close + 1;
          continue;
        }
      }
      parenStack.push({ open: index, content: false, space: -1, afterSpace: -1 });
    } else if (ch === ")") {
      const frame = parenStack.pop();
      if (frame) {
        parenMeta.set(frame.open, { close: index, afterSpace: frame.afterSpace, angle: false });
        const parent = parenStack.at(-1);
        if (parent && parent.space === -1 && frame.space !== -1) {
          parent.space = frame.space;
          parent.afterSpace = frame.afterSpace;
        }
      }
    } else if (topParen?.content && topParen.space === -1 && WHITESPACE2.test(ch)) {
      topParen.space = index;
    }
    index += 1;
  }
  return { closeBracket, parenMeta };
}
function fenceLanguageEnd(text, start, attached = false) {
  const match = execAt(FLATTENED_FENCE_LANG, text, start);
  return match && (attached || KNOWN_FENCE_LANGUAGES.has(match[1].toLowerCase())) ? start + match[0].length : start;
}
function stripFenceLang(content) {
  return content.slice(fenceLanguageEnd(content, 0)).trim();
}

// src/shared/bot-quiet-result.ts
var BOT_QUIET_MARKER = "NO_REPLY";
var MARKER_TAIL = "(?:[`*_.!]*|[^\\s_]\\S{0,15})";
var MARKER_LINE = `[\`*_]*${BOT_QUIET_MARKER}(?=${MARKER_TAIL}(?!\\S))\\S*`;
var ONLY_MARKER_LINES = new RegExp(
  `^\\s*${MARKER_LINE}(?:[^\\S\\n]*\\n\\s*${MARKER_LINE})*\\s*$`,
  "u"
);
function isExactQuietMarker(message) {
  return message.trim() === BOT_QUIET_MARKER;
}
var MARKER_WITH_CLOSER = new RegExp(`(?:^|\\s)([\`*_]*${BOT_QUIET_MARKER}\\S*[\`*_~])`, "g");
var INLINE_MARKER_START = new RegExp(`^${BOT_QUIET_MARKER}${MARKER_TAIL}[ \\t]+`, "u");
var LEADING_MARKER_LINES = new RegExp(
  `^(?:[ \\t]*[\`*_]*${BOT_QUIET_MARKER}${MARKER_TAIL}[ \\t]*\\r?\\n(?:[ \\t]*\\r?\\n)*)+`,
  "u"
);

// src/shared/agent-status/presentation/agent-shown-message.ts
function agentShownMessage(message) {
  return message && !isExactQuietMarker(message) ? message : "";
}

// src/shared/orchestration/workers/dispatch-brief-pointer.ts
var BRIEF_POINTER_SCAN_LIMIT = 1024;
var BRIEF_POINTER_RE = /^\s*(?:<pasted_content[^>]{0,64}>\s*)*You are a worker started by Orca, the multi-agent IDE you are running in\. Get your task from Orca by running `?(?:orca(?:-dev|-ide)?)\s+orchestration\s+brief\s+--dispatch\s+(ctx_[A-Za-z0-9_-]+)`?(?:,\s+then follow it\.?)?(?:[ \t]+[^\r\n]+)?(?:\s*<\/pasted_content>)*\s*$/;
function getOrcaDispatchBriefPointerDispatchId(prompt) {
  const match = BRIEF_POINTER_RE.exec(prompt.slice(0, BRIEF_POINTER_SCAN_LIMIT));
  return match?.[1] ?? null;
}

// src/shared/text/whitespace-code.ts
function isWhitespaceCode(code) {
  return code === 32 || code >= 9 && code <= 13 || code >= 160 && (code === 160 || code === 5760 || code >= 8192 && code <= 8202 || code === 8232 || code === 8233 || code === 8239 || code === 8287 || code === 12288 || code === 65279);
}

// src/shared/orchestration/workers/orca-dispatch-status-prompt.ts
var ORCA_DISPATCH_STATUS_PREAMBLE_PREFIX = "You are working inside Orca, a multi-agent IDE.";
var ORCA_DISPATCH_STATUS_TASK_MARKER = "=== TASK ===";
var ORCA_DISPATCH_PROMPT_LEAD_LINE = "Please carry out this task from my Orca coordinator by following the brief I pasted below.";
var ORCA_DISPATCH_STATUS_SOURCE_SCAN_LIMIT = 24576;
var PASTED_CONTENT_OPEN_TAG = "<pasted_content";
var PASTED_CONTENT_OPEN_TAG_MAX_LENGTH = 64;
function findOrcaDispatchPreambleStart(value) {
  const scanEnd = Math.min(value.length, ORCA_DISPATCH_STATUS_SOURCE_SCAN_LIMIT);
  let start = skipTrimWhitespace(value, 0, scanEnd);
  if (value.startsWith(ORCA_DISPATCH_PROMPT_LEAD_LINE, start)) {
    start = skipTrimWhitespace(value, start + ORCA_DISPATCH_PROMPT_LEAD_LINE.length, scanEnd);
  }
  if (value.startsWith(PASTED_CONTENT_OPEN_TAG, start)) {
    const tagLength = value.slice(start, start + PASTED_CONTENT_OPEN_TAG_MAX_LENGTH).indexOf(">");
    if (tagLength === -1) {
      return -1;
    }
    start = skipTrimWhitespace(value, start + tagLength + 1, scanEnd);
  }
  return start + ORCA_DISPATCH_STATUS_PREAMBLE_PREFIX.length <= scanEnd && value.startsWith(ORCA_DISPATCH_STATUS_PREAMBLE_PREFIX, start) ? start : -1;
}
function skipTrimWhitespace(value, from, scanEnd) {
  let index = from;
  while (index < scanEnd && isWhitespaceCode(value.charCodeAt(index))) {
    index++;
  }
  return index;
}
function findOrcaDispatchTaskMarkerIndex(value) {
  let searchFrom = 0;
  while (searchFrom < value.length) {
    const markerIndex = value.indexOf(ORCA_DISPATCH_STATUS_TASK_MARKER, searchFrom);
    if (markerIndex === -1) {
      break;
    }
    const markerEnd = markerIndex + ORCA_DISPATCH_STATUS_TASK_MARKER.length;
    const startsLine = markerIndex === 0 || isLineBreak(value.charCodeAt(markerIndex - 1));
    const endsLine = markerEnd === value.length || isLineBreak(value.charCodeAt(markerEnd));
    if (startsLine && endsLine) {
      return markerIndex;
    }
    searchFrom = markerEnd;
  }
  return value.includes("\n") || value.includes("\r") ? -1 : value.indexOf(ORCA_DISPATCH_STATUS_TASK_MARKER);
}
function isLineBreak(code) {
  return code === 10 || code === 13;
}

// src/shared/agent-status/presentation/agent-row-primary-text.ts
var ORCA_DISPATCH_TASK_MARKER = ORCA_DISPATCH_STATUS_TASK_MARKER;
var ORCA_DISPATCH_TASK_ID_MARKER = "Your task ID is:";
var ORCA_DISPATCH_TASK_PREVIEW_SCAN_LIMIT = 512;
var ORCA_DISPATCH_TASK_ID_SCAN_LIMIT = 1024;
var ORCA_DISPATCH_TASK_MARKER_SCAN_LIMIT = 32768;
var ATTACHED_FILE_LEAD = /^<file name="([^"]+)/;
var ATTACHED_FILE_CLOSER = "</file>";
var PASTED_DATA_LEAD = /^(?:\{\s*"[^"]*"\s*:|\[\s*\{\s*"|\[\s*"[^"]*"\s*,|<\?xml\s|<!doctype\s)/i;
function isOrcaDispatchPrompt(prompt) {
  return findOrcaDispatchPreambleStart(prompt) !== -1 || getOrcaDispatchBriefPointerDispatchId(prompt) !== null;
}
function orchestrationLabelsMatchLiveDispatch(entry) {
  const liveDispatchId = getOrcaDispatchBriefPointerDispatchId(entry.prompt);
  if (liveDispatchId) {
    const orchestrationDispatchId = entry.orchestration?.dispatchId?.trim();
    return Boolean(orchestrationDispatchId && liveDispatchId === orchestrationDispatchId);
  }
  if (!isOrcaDispatchPrompt(entry.prompt)) {
    return false;
  }
  const orchestrationTaskId = entry.orchestration?.taskId?.trim();
  if (!orchestrationTaskId) {
    return false;
  }
  const liveTaskId = getOrcaDispatchTaskId(entry.prompt);
  if (!liveTaskId) {
    return true;
  }
  return liveTaskId === orchestrationTaskId;
}
function getAgentRowPrimaryText(entry) {
  if (orchestrationLabelsMatchLiveDispatch(entry)) {
    return entry.orchestration?.displayName?.trim() || entry.orchestration?.taskTitle?.trim() || getOrcaDispatchTaskPreview(entry.prompt);
  }
  if (isOrcaDispatchPrompt(entry.prompt)) {
    return getOrcaDispatchTaskPreview(entry.prompt);
  }
  return getAgentPromptLabel(entry.prompt);
}
function getAgentPromptLabel(prompt) {
  const text = prompt.trim();
  const attachedFile = ATTACHED_FILE_LEAD.exec(text);
  if (attachedFile) {
    const closer = text.lastIndexOf(ATTACHED_FILE_CLOSER);
    const afterFiles = closer === -1 ? "" : text.slice(closer + ATTACHED_FILE_CLOSER.length);
    return getAgentPromptLabel(afterFiles) || getRuntimePathBasename(attachedFile[1]);
  }
  return PASTED_DATA_LEAD.test(text) ? "" : text;
}
function getOrcaDispatchTaskId(prompt) {
  const start = findOrcaDispatchPreambleStart(prompt);
  if (start === -1) {
    return null;
  }
  const scan = prompt.slice(start, start + ORCA_DISPATCH_TASK_ID_SCAN_LIMIT);
  const markerIndex = scan.indexOf(ORCA_DISPATCH_TASK_ID_MARKER);
  if (markerIndex === -1) {
    return null;
  }
  const afterMarker = scan.slice(markerIndex + ORCA_DISPATCH_TASK_ID_MARKER.length).trimStart();
  const idEnd = afterMarker.search(/\s/);
  const idLine = idEnd === -1 ? afterMarker : afterMarker.slice(0, idEnd);
  return idLine || null;
}
function getOrcaDispatchTaskPreview(prompt) {
  const start = findOrcaDispatchPreambleStart(prompt);
  if (start === -1) {
    return "";
  }
  const scan = prompt.slice(
    start,
    start + ORCA_DISPATCH_TASK_MARKER_SCAN_LIMIT + ORCA_DISPATCH_TASK_PREVIEW_SCAN_LIMIT
  );
  const taskMarkerIndex = findOrcaDispatchTaskMarkerIndex(scan);
  if (taskMarkerIndex === -1) {
    return "";
  }
  const taskBodyStart = taskMarkerIndex + ORCA_DISPATCH_TASK_MARKER.length;
  const taskBody = scan.slice(taskBodyStart, taskBodyStart + ORCA_DISPATCH_TASK_PREVIEW_SCAN_LIMIT);
  for (const line of taskBody.split(/\r?\n/)) {
    const preview = line.trim().replace(/\s+/g, " ");
    if (preview) {
      return preview;
    }
  }
  return "";
}

// src/shared/native-chat/input/questions/codex-async-question-input.ts
var CODEX_ASYNC_QUESTION_TOOL = "request_user_input_async";

// src/shared/native-chat/tools/native-chat-tidy-command.ts
var CD_QUOTED = /"(?:[^"\\]|\\\\|\\"(?!\s*(?:&&|;))|\\(?!["\\]))*\\?"/.source;
var CD_PATH = /(?:[^\s;&|\\"']|"[^"]*"|'[^']*'|\\\S|\\ (?![\s;&|]))+(?:\\(?=\s|(?:;|&&)\s))?/.source;
var LEADING_CD = new RegExp(
  `^\\s*cd[ \\t]+(?:('[^']*')|(${CD_QUOTED})|${CD_PATH})\\s*(?:&&|;|\\n)\\s*`
);

// src/shared/git/paths/git-cquoted-path.ts
var utf8Decoder = new TextDecoder("utf-8", { ignoreBOM: true });

// src/shared/native-chat/tools/native-chat-begin-patch.ts
var END = "*** End Patch";
var END_LINE = `
${END}`;
var FILE_HEADER = /^\*\*\* (Add|Update|Delete) File: (.+)$/;
var FIRST_FILE_HEADER = new RegExp(FILE_HEADER.source, "m");

// src/shared/native-chat/tools/native-chat-tool-activity.ts
var COMMAND_TOOL_NAMES = /* @__PURE__ */ new Set([
  "bash",
  "shell",
  "powershell",
  "terminal",
  "execute",
  "run_command",
  "run_commands",
  "run_shell_command",
  "shell_command",
  "exec_command",
  "run_terminal_cmd",
  "run_terminal_command"
]);
function isCommandToolName(name) {
  return COMMAND_TOOL_NAMES.has(name.trim().toLowerCase());
}

// src/shared/text/regex-escaping.ts
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// src/shared/cli/orca-cli-display-command.ts
var ORCA_CLI_SHELL_LAUNCHER = '"${ORCA_CLI_COMMAND:-orca}"';
var ORCA_CLI_PATH = String.raw`/(?:[\w./:=@,+-]*/)?orca(?:-dev|-ide)?`;
var WHOLE_ORCA_CLI_PATH = new RegExp(`^${ORCA_CLI_PATH}$`);
var RUN_PREFIX = String.raw`(?:^|[;&|(\n])(?:[ \t]*(?:(?:if|then|elif|else|do|while|until|!|\{)(?=[ \t])|[A-Za-z_]\w*=(?:[^\s;&|()'"\\]|\\.|'[^']*'|"(?:\\[\s\S]|[^"\\])*")*(?=[ \t])|timeout[ \t]+[^\s;&|()'"]+(?=[ \t])))*[ \t]*`;
var PROGRAM_WORD_END = String.raw`(?=[\s;&|()<>]|\\\r?\n|$)`;
function atRunPosition(launcher) {
  return new RegExp(
    String.raw`(${RUN_PREFIX})(?:${launcher})${PROGRAM_WORD_END}|'[^']*(?:'|$)|"(?:\\[\s\S]|[^"\\])*(?:"|$)|\\[\s\S]`,
    "g"
  );
}
var SHELL_LAUNCHER = escapeRegex(ORCA_CLI_SHELL_LAUNCHER);
var SHELL_LAUNCHER_AT_RUN_POSITION = atRunPosition(SHELL_LAUNCHER);
var LAUNCHER_AT_RUN_POSITION = atRunPosition(`${SHELL_LAUNCHER}|${ORCA_CLI_PATH}`);
function plainLauncher(match, runPrefix) {
  return runPrefix === void 0 ? match : `${runPrefix}orca`;
}
function orcaCliDisplayToolInput(toolName, input, shortensPath = false) {
  const mayRunLauncher = input.includes(ORCA_CLI_SHELL_LAUNCHER) || shortensPath && input.includes("/orca");
  return mayRunLauncher && isCommandToolName(toolName ?? "") ? input.replace(
    shortensPath ? LAUNCHER_AT_RUN_POSITION : SHELL_LAUNCHER_AT_RUN_POSITION,
    plainLauncher
  ) : input;
}

// src/shared/agent-status/presentation/agent-tool-preview.ts
function trimmedString(value) {
  return typeof value === "string" ? value.trim() : "";
}
function agentToolPreviewInput(entry, allowsBareInput, shortensOrcaPath = false) {
  const toolName = trimmedString(entry.toolName);
  const rawInput = trimmedString(entry.toolInput);
  if (!rawInput || !toolName && !allowsBareInput) {
    return "";
  }
  return orcaCliDisplayToolInput(toolName, rawInput, shortensOrcaPath);
}
function agentToolDisplayName(toolName) {
  const name = trimmedString(toolName);
  return name === CODEX_ASYNC_QUESTION_TOOL ? "question" : name;
}
function formatAgentToolPreviewLine(entry, allowsBareInput, shortensOrcaPath = false) {
  const toolName = agentToolDisplayName(entry.toolName);
  const toolInput = agentToolPreviewInput(entry, allowsBareInput, shortensOrcaPath);
  if (toolName && toolInput) {
    return `${toolName}: ${toolInput}`;
  }
  return toolName || toolInput;
}

// src/shared/connector-webhook-id-pattern.ts
var WEBHOOK_HOOK_ID_PATTERN = /^wh_[A-Za-z0-9]{16}$/;

// src/shared/native-chat/visuals/native-chat-visual-image-extension.ts
var NATIVE_CHAT_VISUAL_IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/i;

// src/shared/native-chat/visuals/native-chat-visual-directive.ts
var NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER = "::orca-visual{";
var NATIVE_CHAT_WEBHOOK_DIRECTIVE_MARKER = "::orca-webhook{";
var DIRECTIVE_MARKERS = [
  NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER,
  NATIVE_CHAT_WEBHOOK_DIRECTIVE_MARKER
];
var NATIVE_CHAT_VISUAL_DIRECTIVE_MAX_LINE_LENGTH = 512;
var NATIVE_CHAT_VISUAL_FILE_MAX_LENGTH = 128;
var NATIVE_CHAT_VISUAL_TITLE_MAX_LENGTH = 120;
var NATIVE_CHAT_VISUAL_MAX_BYTES = 512 * 1024;
var FILE_NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*$/u;
var WINDOWS_DEVICE_BASE_NAME = /^(?:con|prn|aux|nul|com[0-9\u00B9\u00B2\u00B3]|lpt[0-9\u00B9\u00B2\u00B3]|conin\$|conout\$)$/i;
var ATTRIBUTE_PATTERN = /^([a-z]+)="([^"]*)"/;
var LINE_SPACE = /^[ \t]*/;
function isNativeChatVisualFileName(name) {
  return isNativeChatVisualPageFileName(name) || isNativeChatVisualImageFileName(name);
}
function isNativeChatVisualPageFileName(name) {
  return name.endsWith(".html") && isScratchBaseName(name);
}
function isNativeChatVisualImageFileName(name) {
  return name.length <= NATIVE_CHAT_VISUAL_FILE_MAX_LENGTH && NATIVE_CHAT_VISUAL_IMAGE_EXTENSION.test(name) && isScratchBaseName(name);
}
function isScratchBaseName(name) {
  if (name.length === 0 || name.length > NATIVE_CHAT_VISUAL_FILE_MAX_LENGTH || !FILE_NAME_PATTERN.test(name) || name.includes("..")) {
    return false;
  }
  const baseName = name.slice(0, name.indexOf("."));
  return !WINDOWS_DEVICE_BASE_NAME.test(baseName);
}
function isPlainAttributeValue(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127 || code === 92) {
      return false;
    }
  }
  return true;
}
function stripLineEnding(line) {
  if (line.endsWith("\r\n")) {
    return line.slice(0, -2);
  }
  return line.endsWith("\n") || line.endsWith("\r") ? line.slice(0, -1) : line;
}
function leadingSpaceCount(line) {
  let count = 0;
  while (line[count] === " ") {
    count += 1;
  }
  return count;
}
function parseAttributes(body) {
  const attributes = /* @__PURE__ */ new Map();
  let rest = body.replace(LINE_SPACE, "");
  while (rest.length > 0) {
    const match = ATTRIBUTE_PATTERN.exec(rest);
    if (!match) {
      return null;
    }
    const [whole, key, value] = match;
    if (attributes.has(key) || !isPlainAttributeValue(value)) {
      return null;
    }
    attributes.set(key, value);
    rest = rest.slice(whole.length);
    const separator = LINE_SPACE.exec(rest)?.[0] ?? "";
    if (rest.length > 0 && separator.length === 0) {
      return null;
    }
    rest = rest.slice(separator.length);
  }
  return attributes;
}
function directiveAttributes(rawLine, marker) {
  const line = stripLineEnding(rawLine);
  if (line.length > NATIVE_CHAT_VISUAL_DIRECTIVE_MAX_LINE_LENGTH || /[\r\n]/.test(line)) {
    return null;
  }
  const indent = leadingSpaceCount(line);
  if (indent > 3 || !line.startsWith(marker, indent)) {
    return null;
  }
  const trimmedEnd = line.replace(/[ \t]+$/, "");
  if (!trimmedEnd.endsWith("}")) {
    return null;
  }
  return parseAttributes(trimmedEnd.slice(indent + marker.length, -1));
}
function parseNativeChatVisualDirectiveLine(rawLine) {
  const attributes = directiveAttributes(rawLine, NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER);
  const file = attributes?.get("file");
  if (!attributes || file === void 0 || !isNativeChatVisualFileName(file)) {
    return null;
  }
  const title = attributes.get("title")?.trim() ?? "";
  if (title.length > NATIVE_CHAT_VISUAL_TITLE_MAX_LENGTH) {
    return null;
  }
  return { file, title: title.length > 0 ? title : null };
}
function parseNativeChatWebhookDirectiveLine(rawLine) {
  const hookId = directiveAttributes(rawLine, NATIVE_CHAT_WEBHOOK_DIRECTIVE_MARKER)?.get("hook");
  return hookId !== void 0 && WEBHOOK_HOOK_ID_PATTERN.test(hookId) ? { hookId } : null;
}
function isNativeChatDirectiveLine(line) {
  if (!line.startsWith("::", leadingSpaceCount(line))) {
    return false;
  }
  return parseNativeChatVisualDirectiveLine(line) !== null || parseNativeChatWebhookDirectiveLine(line) !== null;
}
var FENCE_OPEN = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
var FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
function fenceStep(fence, bare) {
  if (fence) {
    const closer = FENCE_CLOSE.exec(bare)?.[1];
    const closes = closer !== void 0 && closer[0] === fence[0] && closer.length >= fence.length;
    return { fence: closes ? null : fence, code: true };
  }
  const opener = FENCE_OPEN.exec(bare)?.[1];
  return opener ? { fence: opener, code: true } : { fence: null, code: false };
}
function withoutNativeChatVisualDirectiveLines(text) {
  if (!DIRECTIVE_MARKERS.some((marker) => text.includes(marker))) {
    return text;
  }
  let fence = null;
  let skipBlank = false;
  const kept = [];
  for (const line of text.split("\n")) {
    const bare = line.replace(/\r$/, "");
    const blank = bare.trim().length === 0;
    if (skipBlank && blank) {
      skipBlank = false;
      continue;
    }
    skipBlank = false;
    const step = fenceStep(fence, bare);
    fence = step.fence;
    if (step.code) {
      kept.push(line);
      continue;
    }
    if (isNativeChatDirectiveLine(line)) {
      const previous = kept.at(-1);
      skipBlank = previous === void 0 || previous.replace(/\r$/, "").trim().length === 0;
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n").replace(/^(?:[ \t]*\r?\n)+/, "").replace(/(?:\r?\n[ \t]*)+$/, "").replace(/\r$/, "");
}

// src/shared/markdown/markdown-indented-code-cursor.ts
var INDENTED_CONTENT_OWNER = /^ {0,3}(?:(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)|\[\^[^\]]+\]:)/;
var UNINDENTED_TEXT = /^[^ \t]/;
function createMarkdownIndentedCodeCursor(content, fences) {
  const inFence = createMarkdownFenceRangeCursor(fences);
  let nextLineStart = 0;
  let inParagraph = false;
  let inOwner = false;
  let isCode = false;
  const readLine = () => {
    const lineStart = nextLineStart;
    const lineEnd = findMarkdownLineEnd(content, lineStart);
    const line = content.slice(lineStart, lineEnd);
    nextLineStart = lineEnd < content.length ? skipMarkdownLineBreak(content, lineEnd) : Infinity;
    isCode = false;
    if (inFence(lineStart)) {
      inParagraph = false;
      inOwner = inOwner && !UNINDENTED_TEXT.test(line);
    } else if (BLANK_LINE.test(line)) {
      inParagraph = false;
    } else if (INDENTED_CODE.test(line)) {
      isCode = !inParagraph && !inOwner;
      inParagraph = !isCode;
    } else {
      inOwner = INDENTED_CONTENT_OWNER.test(line) || inOwner && (inParagraph || line.startsWith(" "));
      inParagraph = !HEADING_OR_BREAK_LINE.test(line);
    }
  };
  return (offset) => {
    while (nextLineStart <= offset) {
      readLine();
    }
    return isCode;
  };
}

// src/shared/markdown/markdown-plain-text.ts
var THEMATIC_BREAK = /^(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
var SETEXT_UNDERLINE = /^(?:=+|-+)$/;
var LINK_REF_DEF = /^\[([^\]]+)\]:\s+(?:<[^>\s]+>|https?:\/\/\S+|mailto:\S+|(?:\.{1,2}\/|\/|#)\S*)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/i;
var BARE_FENCE_OPENER = /^[ ]{0,3}(?:`{3,}|~{3,})[ \t]*(?:[a-z0-9_+.#-]+[ \t]*)?$/i;
var BLOCK_LINE_START = /^(?:>(?:[\s>]|$)|#{1,6}(?:\s+|$)|(?:[-*+]|\d{1,9}[.)])\s+)/;
var TABLE_DELIM_CELL = /^:?-+:?$/;
var TABLE_SINGLE_DELIM_CELL = /^:?-{3,}:?$/;
function markdownPlainText(markdown) {
  if (!markdown) {
    return "";
  }
  const blocks = collectBlockLines(markdown);
  const tableRows = findTableRows(blocks);
  const refDefs = /* @__PURE__ */ new Set();
  for (let i = 0; i < blocks.length; i += 1) {
    const match = !blocks[i].isCode && !tableRows.has(i) ? LINK_REF_DEF.exec(blocks[i].text) : null;
    if (match) {
      refDefs.add(match[1].trim().toLowerCase());
    }
  }
  const parts = [];
  let paragraph = [];
  let canSetext = false;
  const flushParagraph = () => {
    if (paragraph.length > 0) {
      parts.push(stripInlineMarkdown(paragraph.join("\n"), refDefs));
      paragraph = [];
      canSetext = false;
    }
  };
  for (let index = 0; index < blocks.length; index += 1) {
    const line = blocks[index];
    const isTable = !line.isCode && tableRows.has(index);
    if (!line.isCode && (!line.text || THEMATIC_BREAK.test(line.text) || !isTable && LINK_REF_DEF.test(line.text) || canSetext && SETEXT_UNDERLINE.test(line.text))) {
      flushParagraph();
    } else if (line.isCode || isTable) {
      flushParagraph();
      parts.push(line.isCode ? line.text : formatTableRow(line, refDefs));
    } else if (BLOCK_LINE_START.test(line.text)) {
      flushParagraph();
      const { text, isHeading } = stripBlockPrefix(line.text);
      if (text && isHeading) {
        parts.push(stripInlineMarkdown(stripTrailingHeadingHashes(text), refDefs));
      } else if (text) {
        paragraph.push(text);
      }
    } else {
      paragraph.push(line.text);
      canSetext = true;
    }
  }
  flushParagraph();
  return parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}
function collectBlockLines(markdown) {
  const rawLines = markdown.split(/\r?\n|\r/);
  const lastCommentLine = rawLines.length > 1 && markdown.includes("<!--") ? rawLines.findLastIndex((raw) => raw.includes("-->")) : -1;
  let fence = createMarkdownFenceTracker();
  const blocks = [];
  let quoteDepth = 0;
  let fenceQuoteDepth = 0;
  let inHtmlComment = false;
  let commentQuoteDepth = 0;
  const html = createHtmlBlockTracker();
  let isIndentedCode;
  let nextLineStart = 0;
  for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex += 1) {
    let line = rawLines[lineIndex];
    const lineStart = nextLineStart;
    nextLineStart = skipMarkdownLineBreak(markdown, lineStart + line.length);
    let depth = 0;
    const maxDepth = fence.insideFence ? fenceQuoteDepth : inHtmlComment ? commentQuoteDepth : Infinity;
    while (depth < maxDepth) {
      const m = /^[ ]{0,3}>(?:[ \t]|(?=>|$))/.exec(line);
      if (!m) {
        break;
      }
      depth += 1;
      line = line.slice(m[0].length);
    }
    if (fence.insideFence && depth < fenceQuoteDepth) {
      fence = createMarkdownFenceTracker();
      fenceQuoteDepth = 0;
      blocks.push({ text: "", isCode: false });
    }
    if (inHtmlComment && depth !== commentQuoteDepth) {
      inHtmlComment = false;
    }
    const isHtmlBlock = html.consume(rawLines[lineIndex], !fence.insideFence && !inHtmlComment);
    if (inHtmlComment) {
      const close = line.indexOf("-->");
      if (close === -1) {
        continue;
      }
      inHtmlComment = false;
      line = line.slice(close + 3);
      if (!line.trim()) {
        continue;
      }
    }
    const wasInside = fence.insideFence;
    if (wasInside || rawLines.length > 1 || BARE_FENCE_OPENER.test(line)) {
      fence.consume(line);
      if (wasInside !== fence.insideFence) {
        fenceQuoteDepth = fence.insideFence ? depth : 0;
        quoteDepth = fence.insideFence ? 0 : depth;
        blocks.push({ text: "", isCode: false });
        continue;
      }
    }
    if (fence.insideFence) {
      blocks.push({ text: line.trim(), isCode: true });
      continue;
    }
    if (depth === 0 && !isHtmlBlock && line.trim() && INDENTED_CODE.test(line)) {
      isIndentedCode ?? (isIndentedCode = createMarkdownIndentedCodeCursor(
        markdown,
        getMarkdownFenceRanges(markdown)
      ));
      if (isIndentedCode(lineStart)) {
        blocks.push({ text: line.trim(), isCode: true });
        continue;
      }
    }
    if (depth !== quoteDepth) {
      blocks.push({ text: "", isCode: false });
      quoteDepth = depth;
    }
    const unquoted = line.trim();
    const commentStart = unquoted.replace(/^(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/, "");
    if (lineIndex < lastCommentLine && commentStart.startsWith("<!--") && findHtmlCommentEnd(commentStart, 0, commentStart.lastIndexOf("-->")) === -1) {
      inHtmlComment = true;
      commentQuoteDepth = depth;
      blocks.push({ text: "", isCode: false });
      continue;
    }
    if (rawLines.length === 1 && unquoted.includes("~~~")) {
      appendFoldedFences(blocks, unquoted);
    } else {
      appendProse(blocks, unquoted);
    }
  }
  return blocks;
}
function appendProse(blocks, text) {
  for (const row of expandFlattenedTableLine(text) ?? [{ text, isCode: false }]) {
    blocks.push(row);
  }
}
function foldedTableSpans(text, spans) {
  const pipes = findUnescapedPipes(text, spans);
  const tables = [];
  let row = 0;
  let width = 0;
  for (let i = 0; i < pipes.length; i++) {
    if (i + 1 < pipes.length && /\S/.test(text.slice(pipes[i] + 1, pipes[i + 1]))) {
      continue;
    }
    if (row && i - row >= (width || 1) && isTableDelimiter(text.slice(pipes[row], pipes[i] + 1))) {
      width = i - row;
      let header = Math.max(0, row - 1 - width);
      if (tables.at(-1)?.end === pipes[header] + 1) {
        header++;
      }
      const start = pipes[header];
      let firstContent = start + 1;
      while (firstContent < pipes[header + 1] && /\s/.test(text[firstContent])) {
        firstContent++;
      }
      tables.push({ start, firstContent, firstCellEnd: pipes[header + 1], end: pipes[i] + 1 });
    } else if (width) {
      tables.at(-1).end = pipes[Math.min(i, row + width)] + 1;
      if (i > row + width) {
        width = 0;
      }
    }
    row = i + 1;
  }
  return tables;
}
function appendFoldedFences(blocks, text) {
  const spans = indexCodeSpans(text, true);
  const tables = foldedTableSpans(text, foldedProseSpans(text, spans, "|"));
  const following = /~{3,}/g;
  following.lastIndex = tables[0]?.end ?? text.length;
  const wrapsTable = following.test(text) && !/\S/.test(text[following.lastIndex] ?? "");
  const lastMarker = text.lastIndexOf("~~~");
  let tableIndex = 0;
  const cell = (at, body = at, markdownFence = false) => {
    while (tableIndex < tables.length && tables[tableIndex].end <= at) {
      tableIndex++;
    }
    const table = tables[tableIndex];
    if (!table || table.start > at) {
      return false;
    }
    return at >= table.firstCellEnd || at === table.firstContent && (body >= table.start || /^~+\s*$/.test(text.slice(at, table.firstCellEnd))) || tableIndex === 0 && (body >= table.start || wrapsTable) || (body === table.start || markdownFence) && table.end <= lastMarker;
  };
  const proseSpans = foldedProseSpans(text, spans, "[");
  const links = precomputeLinks(text, text, spans, false);
  let localLinks;
  const linkAt = (at, index) => {
    const close = index.closeBracket.get(at);
    return close === void 0 ? -1 : linkEndOf(text, at, close, index, text.length, void 0);
  };
  const lastCommentClose = text.lastIndexOf("-->");
  const closes = /\s(~{3,})(?=\s|$)/g;
  const findClose = (body, length, explicit, markdownFence) => {
    const afterTable = tableIndex > 0;
    const tableStart = tables[tableIndex]?.start;
    closes.lastIndex = body - 1;
    for (let match = closes.exec(text); match; match = closes.exec(text)) {
      const at = match.index + 1;
      if (match[1].length < length || cell(at, explicit ? body : at, markdownFence)) {
        continue;
      }
      if (text[body] !== "|") {
        return at;
      }
      let left = at;
      let right = closes.lastIndex;
      while (left > 0 && /\s/.test(text[left - 1])) {
        left--;
      }
      while (right < text.length && /\s/.test(text[right])) {
        right++;
      }
      if (text[left - 1] === "|" && text[right] === "|" && (tableStart === void 0 || right !== tableStart && (left - 1 === body || afterTable && body < tableStart))) {
        continue;
      }
      return at;
    }
    return -1;
  };
  let start = 0;
  let skipUntil = 0;
  for (const { index, 0: marker } of text.matchAll(/<|\[|`+|~{3,}/g)) {
    if (index < Math.max(start, skipUntil)) {
      continue;
    }
    const escaped = isEscapedAt(text, index);
    if (marker[0] === "`") {
      const offset = escaped ? 1 : 0;
      skipUntil = spans.get(index + offset) ?? 0;
      if (!skipUntil && marker.length - offset >= 3) {
        break;
      }
      continue;
    }
    if (escaped) {
      continue;
    }
    if (marker === "<") {
      skipUntil = matchAngleToken(text, index, lastCommentClose)?.end ?? 0;
      continue;
    }
    if (marker === "[") {
      skipUntil = linkAt(index, links);
      if (skipUntil < 0 && proseSpans !== spans) {
        localLinks ?? (localLinks = precomputeLinks(text, text, proseSpans, false));
        skipUntil = linkAt(index, localLinks);
      }
      continue;
    }
    if (cell(index) || index > 0 && !/\s/.test(text[index - 1])) {
      continue;
    }
    const end = index + marker.length;
    let info = end;
    while (info < text.length && /\s/.test(text[info])) {
      info++;
    }
    const attached = info === end;
    const body = attached ? fenceLanguageEnd(text, info, true) : info;
    if (attached && body === end) {
      continue;
    }
    const markdown = /^(?:md|markdown)$/i.test(text.slice(info, body).trimEnd());
    const closing = findClose(body, marker.length, attached || index === 0, markdown);
    const knownLanguage = attached && fenceLanguageEnd(text, info) > info;
    if (closing < 0 && !knownLanguage && (attached || index > 0)) {
      break;
    }
    if (closing === body && !knownLanguage) {
      skipUntil = closes.lastIndex;
      continue;
    }
    if (index > start) {
      appendProse(blocks, text.slice(start, index).trimStart());
    }
    blocks.push({
      text: text.slice(body, closing < 0 ? text.length : closing).trim(),
      isCode: true
    });
    start = closing < 0 ? text.length : closes.lastIndex;
  }
  if (start < text.length) {
    appendProse(blocks, text.slice(start).trim());
  }
}
function findUnescapedPipes(text, spans) {
  if (!text.includes("|")) {
    return [];
  }
  const codeSpans = spans ?? indexCodeSpans(text);
  const positions = [];
  for (let index = 0; index < text.length; ) {
    const skip = text[index] === "\\" && index + 1 < text.length ? index + 2 : codeSpans.get(index);
    if (skip !== void 0) {
      index = skip;
      continue;
    }
    if (text[index] === "|") {
      positions.push(index);
    }
    index += 1;
  }
  return positions;
}
function expandFlattenedTableLine(trimmed) {
  const pipes = findUnescapedPipes(trimmed);
  const rowBreaks = [];
  for (let p = 0; p + 1 < pipes.length; p += 1) {
    if (!/\S/.test(trimmed.slice(pipes[p] + 1, pipes[p + 1]))) {
      rowBreaks.push(p);
    }
  }
  if (pipes.length < 4 || rowBreaks.length === 0) {
    return null;
  }
  const prefix = trimmed.slice(0, pipes[0]).trim();
  const rows = [];
  let rowStart = pipes[0];
  for (const breakIndex of rowBreaks) {
    rows.push(trimmed.slice(rowStart, pipes[breakIndex] + 1).trim());
    rowStart = pipes[breakIndex + 1];
  }
  const delimRow = rows.find((row) => isTableDelimiter(row));
  const delimCells = delimRow ? splitTableCells(delimRow).length : 0;
  const lastPipe = pipes.at(-1);
  const trailing = trimmed.slice(lastPipe + 1).trim();
  const splitSuffix = Boolean(trailing) && delimCells > 0 && pipes.length - 1 - rowBreaks.at(-1) >= delimCells + 1;
  rows.push(trimmed.slice(rowStart, splitSuffix ? lastPipe + 1 : void 0).trim());
  if (!delimRow && !isTableDelimiter(rows.at(-1))) {
    return null;
  }
  return [
    ...prefix ? [{ text: prefix, isCode: false }] : [],
    ...rows.map((text) => ({ text, isCode: false })),
    ...splitSuffix ? [{ text: trailing, isCode: false }] : []
  ];
}
function findTableRows(blocks) {
  var _a;
  const rows = /* @__PURE__ */ new Set();
  let markedBodyThrough = 0;
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].isCode) {
      continue;
    }
    const pipes = (_a = blocks[i]).pipes ?? (_a.pipes = findUnescapedPipes(blocks[i].text));
    if (!isTableDelimiter(blocks[i].text, pipes)) {
      continue;
    }
    rows.add(i);
    if (i > 0 && canBeTableContentRow(blocks[i - 1])) {
      rows.add(i - 1);
    }
    if (i >= markedBodyThrough) {
      let body = i + 1;
      while (body < blocks.length && canBeTableContentRow(blocks[body])) {
        rows.add(body);
        body += 1;
      }
      markedBodyThrough = body;
    }
  }
  return rows;
}
function canBeTableContentRow(line) {
  return !line.isCode && Boolean(line.text) && !THEMATIC_BREAK.test(line.text) && !BLOCK_LINE_START.test(line.text) && (line.pipes ?? (line.pipes = findUnescapedPipes(line.text))).length >= 1;
}
function splitTableCells(trimmed, pipes = findUnescapedPipes(trimmed)) {
  const raw = [];
  let s = 0;
  for (const pipe of pipes) {
    raw.push(trimmed.slice(s, pipe));
    s = pipe + 1;
  }
  raw.push(trimmed.slice(s));
  const start = trimmed.startsWith("|") && !raw[0].trim() ? 1 : 0;
  const dropEnd = raw.length > start && !raw.at(-1).trim() && pipes.at(-1) === trimmed.length - 1;
  return raw.slice(start, dropEnd ? -1 : void 0).map((cell) => cell.trim());
}
function isTableDelimiter(trimmed, pipes = findUnescapedPipes(trimmed)) {
  const cells = pipes.length > 0 ? splitTableCells(trimmed, pipes) : [];
  const hasOuterPipes = trimmed.startsWith("|") && pipes.at(-1) === trimmed.length - 1;
  return cells.length === 1 ? (hasOuterPipes ? TABLE_DELIM_CELL : TABLE_SINGLE_DELIM_CELL).test(cells[0]) : cells.length > 1 && cells.every((cell) => TABLE_DELIM_CELL.test(cell));
}
function formatTableRow(line, refDefs) {
  const pipes = line.pipes ?? (line.pipes = findUnescapedPipes(line.text));
  return isTableDelimiter(line.text, pipes) ? "" : splitTableCells(line.text, pipes).map((c) => stripInlineMarkdown(c.replace(/\\\|/g, "|"), refDefs)).join(" ");
}
function stripTrailingHeadingHashes(text) {
  const t = text.trimEnd();
  let end = t.length;
  while (end > 0 && t[end - 1] === "#") {
    end -= 1;
  }
  return end < t.length && end > 0 && /[ \t]/.test(t[end - 1]) ? t.slice(0, end).trimEnd() : text;
}
function stripBlockPrefix(trimmed) {
  let text = trimmed;
  let isHeading = false;
  for (; ; ) {
    if (text[0] === ">" && (!text[1] || /[\s>]/.test(text[1]))) {
      text = text.slice(1).trimStart();
      continue;
    }
    const heading = /^#{1,6}(?:\s+|$)/.exec(text);
    if (heading) {
      isHeading = true;
      text = text.slice(heading[0].length).trimStart();
      continue;
    }
    const list = /^(?:[-*+]|\d{1,9}[.)])\s+/.exec(text);
    if (!list) {
      break;
    }
    text = text.slice(list[0].length).replace(/^\[[ xX]\]\s+/, "").trimStart();
  }
  return { text, isHeading };
}

// mobile/src/components/markdown/parsing/markdown-preview-line.ts
var PREVIEW_SOURCE_CHARS = 1e3;
function markdownPreviewLine(text) {
  return markdownPlainText(text.slice(0, PREVIEW_SOURCE_CHARS));
}

// mobile/src/worktree/row-presentation/worktree-display-name.ts
function shortBranchName(branch) {
  return branch?.replace(/^refs\/heads\//, "") ?? "";
}

// mobile/src/agents/agent-list-row-text.ts
function agentListTitle(agent) {
  return agent.conversationName?.trim() || agent.displayName?.trim() || agent.taskTitle?.trim() || getAgentRowPrimaryText({ prompt: agent.prompt }) || formatAgentTypeLabel(agent.agentType);
}
function oneLine(text) {
  return text?.replace(/\s+/g, " ").trim() ?? "";
}
function lastMessage(agent) {
  const message = agentShownMessage(agent.lastAssistantMessage);
  return message ? markdownPreviewLine(withoutNativeChatVisualDirectiveLines(message)) : "";
}
function agentListPreview(agent, group, title) {
  const tool = group === null ? "" : oneLine(formatAgentToolPreviewLine(agent, false, group !== "needs-you"));
  const preview = group === "needs-you" || group === "working" ? tool || lastMessage(agent) : lastMessage(agent) || tool;
  if (preview) {
    return preview;
  }
  const prompt = getAgentRowPrimaryText({ prompt: agent.prompt });
  return oneLine(prompt) === title ? "" : markdownPreviewLine(prompt);
}
function agentListEntryMatches(entry, query) {
  const { agent } = entry;
  return [
    agentListTitle(agent),
    agent.activity?.listed === true ? agent.activity.title : null,
    entry.workspaceName,
    shortBranchName(entry.branch),
    entry.repo,
    formatAgentTypeLabel(agent.agentType),
    agent.prompt,
    agent.lastAssistantMessage
  ].some((field) => field != null && includesComposedSearchText(foldSearchText(field), query));
}

// src/shared/agent-status/presentation/agent-list-status.ts
var AGENT_LIST_STATUS_RANK = {
  waiting: 0,
  blocked: 1,
  permission: 2,
  failed: 3,
  unconfirmed: 4,
  working: 5,
  monitoring: 6,
  // A user's Stop is not news, so it follows live work, but it is not a finish either.
  interrupted: 7,
  unverifiable: 8,
  done: 9,
  idle: 10
};
function agentListStatusNeedsYou(status) {
  return status === "waiting" || status === "blocked" || status === "permission";
}

// src/shared/agent-status/lifecycle/agent-lead-status-fold.ts
function isLeadDoneUnderMonitoring(row) {
  return row.state === "working" && row.workingMode === "monitoring" && row.mainAgent?.state === "done" && row.claudeTaskWakeupPending === void 0;
}
function isClaudeLeadAwaitingWatchedShell(row) {
  return row.agentType === "claude" && row.restoredUnconfirmed !== true && row.mirroredEvidenceReceivedAt === void 0 && row.mainAgent?.shellEndWatched === true && isLeadDoneUnderMonitoring(row);
}

// src/shared/agent-status/contracts/agent-status-freshness.ts
var AGENT_STATUS_STALE_AFTER_MS = 30 * 60 * 1e3;
var AGENT_STATUS_HYDRATE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1e3;
function agentStatusAuthorityObservedAt(entry) {
  return entry.evidenceObservedAt ?? entry.updatedAt;
}
function agentStatusEvidenceObservedAt(entry) {
  return entry.mirroredEvidenceReceivedAt ?? agentStatusAuthorityObservedAt(entry);
}
function isAgentStatusFresh(entry, now = Date.now(), staleAfterMs = AGENT_STATUS_STALE_AFTER_MS) {
  return entry.restoredUnconfirmed !== true && (entry.structuredHostOwned === true || isClaudeLeadAwaitingWatchedShell(entry) || now - agentStatusEvidenceObservedAt(entry) <= staleAfterMs);
}

// src/shared/agent-status/lifecycle/agent-turn-outcome.ts
var AGENT_JOURNAL_TURN_OUTCOMES = [
  "success",
  "failure",
  "cancellation",
  "superseded"
];
var AGENT_TURN_OUTCOMES = [
  ...AGENT_JOURNAL_TURN_OUTCOMES,
  "interruption",
  "unconfirmed"
];
function isAgentTurnOutcome(value) {
  return AGENT_TURN_OUTCOMES.some((known) => known === value);
}

// src/shared/agent-status/lifecycle/agent-main-agent-verdict.ts
function agentMainAgentVerdict(row) {
  if (row.mainAgent && row.mainAgent.state !== "done") {
    return null;
  }
  const outcome = row.mainAgent?.outcome;
  if (outcome !== void 0) {
    return isAgentTurnOutcome(outcome) ? outcome : null;
  }
  return row.state === "done" && row.interrupted === true ? "cancellation" : null;
}
function agentVerdictDisplayMark(row) {
  switch (agentMainAgentVerdict(row)) {
    case "failure":
    case "interruption":
      return "failed";
    case "cancellation":
    case "superseded":
      return row.state === "done" ? "interrupted" : null;
    case "unconfirmed":
      return row.state === "done" ? "unconfirmed" : null;
    case "success":
    case null:
      return null;
  }
}

// src/shared/agent-status/presentation/agent-row-decay-state.ts
function resolveDecayedAgentRowState(entry, hasLivePty) {
  return hasLivePty && entry.state !== "done" && entry.restoredUnconfirmed !== true ? "unverifiable" : "idle";
}

// mobile/src/worktree/agent-lineage/agent-row-display.ts
function agentDotState(row, now) {
  const mark = agentVerdictDisplayMark(row);
  if (mark) {
    return mark;
  }
  if (row.state === "done") {
    return "done";
  }
  if (!isAgentStatusFresh({ ...row, mainAgent: void 0 }, now)) {
    return resolveDecayedAgentRowState(row, row.hasLivePty === true);
  }
  if (row.state === "working") {
    return row.workingMode === "monitoring" ? "monitoring" : "working";
  }
  return row.state === "blocked" || row.state === "waiting" ? row.state : "idle";
}
function agentRowTimeAt(row) {
  if (row.state !== "done" && row.mainAgent && agentVerdictDisplayMark(row) === "failed") {
    return row.mainAgent.stateStartedAt;
  }
  return row.stateStartedAt;
}

// mobile/src/worktree/agent-lineage/agent-row-lineage.ts
function buildAgentRowLineageTree(rows) {
  const byPaneKey = /* @__PURE__ */ new Map();
  for (const row of rows) {
    if (!byPaneKey.has(row.paneKey)) {
      byPaneKey.set(row.paneKey, row);
    }
  }
  const childrenByParentPaneKey = /* @__PURE__ */ new Map();
  const childPaneKeys = /* @__PURE__ */ new Set();
  for (const row of rows) {
    const parentPaneKey = row.parentPaneKey;
    if (!parentPaneKey || parentPaneKey === row.paneKey || !byPaneKey.has(parentPaneKey)) {
      continue;
    }
    childPaneKeys.add(row.paneKey);
    const siblings = childrenByParentPaneKey.get(parentPaneKey);
    if (siblings) {
      siblings.push(row);
    } else {
      childrenByParentPaneKey.set(parentPaneKey, [row]);
    }
  }
  const rootRows = rows.filter((row) => !childPaneKeys.has(row.paneKey));
  if (rootRows.length === 0 && rows.length > 0) {
    return { rootRows: [...rows], childrenByParentPaneKey: /* @__PURE__ */ new Map() };
  }
  return { rootRows, childrenByParentPaneKey };
}
function flattenAgentRowLineage(rows) {
  const { rootRows, childrenByParentPaneKey } = buildAgentRowLineageTree(rows);
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const ancestors = /* @__PURE__ */ new Set();
  const visit = (row, depth) => {
    if (ancestors.has(row.paneKey)) {
      return void 0;
    }
    seen.add(row.paneKey);
    const node = { row, depth, children: [] };
    out.push(node);
    ancestors.add(row.paneKey);
    for (const child of childrenByParentPaneKey.get(row.paneKey) ?? []) {
      const childNode = visit(child, depth + 1);
      if (childNode) {
        node.children.push(childNode);
      }
    }
    ancestors.delete(row.paneKey);
    return node;
  };
  for (const root of rootRows) {
    visit(root, 0);
  }
  for (const row of rows) {
    if (!seen.has(row.paneKey)) {
      seen.add(row.paneKey);
      out.push({ row, depth: 0, children: [] });
    }
  }
  return out;
}

// mobile/src/agents/agent-list-rows.ts
function agentStatusGroup(state) {
  if (agentListStatusNeedsYou(state)) {
    return "needs-you";
  }
  const rank = AGENT_LIST_STATUS_RANK[state];
  if (rank < AGENT_LIST_STATUS_RANK.working) {
    return "failed";
  }
  if (rank <= AGENT_LIST_STATUS_RANK.monitoring) {
    return "working";
  }
  return state === "idle" ? "idle" : "done";
}
function listedAgentVerdict(agent) {
  return agent.activity?.listed === true ? agent.activity : void 0;
}
function keyPart(value) {
  return value.replaceAll("%", "%25").replaceAll(":", "%3A");
}
function agentListRowKey(hostId, paneKey, server) {
  return `${keyPart(hostId)}:${server ? `${server}:` : ""}${keyPart(paneKey)}`;
}
function agentExecutionHostId(entry) {
  const host = entry.executionHost;
  if (typeof host === "string") {
    return host || void 0;
  }
  return typeof host === "object" && host !== null && "id" in host && typeof host.id === "string" ? host.id : void 0;
}
function liveHostAgents(info, state) {
  return state === "connected" && !info?.catalogUnavailable ? info?.agents : void 0;
}
function hostAgents(input, hostId) {
  const info = input.worktreeInfo[hostId];
  const state = input.hostStates[hostId];
  const connected = state === "connected";
  const liveAgents = liveHostAgents(info, state);
  const live = liveAgents !== void 0;
  const rowKey = (server, paneKey) => agentListRowKey(hostId, paneKey, server);
  const keyOf = (entry) => rowKey(agentExecutionHostId(entry), entry.agent.paneKey);
  const pending = (key, entry) => {
    const write = input.pendingActivity?.[key];
    const verdict = listedAgentVerdict(entry.agent);
    if (!write || !verdict || Math.max(verdict.sortAt, entry.agent.stateStartedAt) > write.through) {
      return void 0;
    }
    return "cleared" in write.change && !verdict.clearable ? void 0 : write.change;
  };
  const entries = (liveAgents ?? info?.lastSeenAgents ?? info?.agents ?? []).filter((entry) => {
    const change = pending(keyOf(entry), entry);
    return entry.agent.activity?.listed !== false && !(change && "cleared" in change);
  });
  const entryByKey = new Map(entries.map((entry) => [keyOf(entry), entry]));
  const toRow = (node, depth, server) => {
    const key = rowKey(server, node.row.paneKey);
    const entry = entryByKey.get(key);
    if (!entry) {
      return null;
    }
    const { agent } = entry;
    const verdict = listedAgentVerdict(agent);
    const liveVerdict = live ? verdict : void 0;
    const change = pending(key, entry);
    const title = verdict?.title.trim() || agentListTitle(agent);
    return {
      key,
      hostId,
      entry,
      title,
      forked: agent.conversationForked === true && title === agent.conversationName?.trim(),
      dotState: !live ? "idle" : verdict ? verdict.status : agentDotState(agent, input.now),
      timeAt: verdict?.sortAt ?? agentRowTimeAt(agent),
      stale: !live,
      offline: !connected,
      // Read state is the host's call; a host that sends none gets no bell and no actions.
      unread: liveVerdict ? change && "unread" in change ? change.unread : liveVerdict.unread : void 0,
      clearable: liveVerdict?.clearable === true && !agentListStatusNeedsYou(liveVerdict.status),
      depth,
      workers: node.children.flatMap((child) => descendants(child, depth + 1, server))
    };
  };
  const descendants = (node, depth, server) => {
    const row = toRow(node, depth, server);
    return row ? [{ ...row, workers: [] }, ...row.workers] : [];
  };
  const byServer = /* @__PURE__ */ new Map();
  for (const entry of entries) {
    const server = agentExecutionHostId(entry);
    const group = byServer.get(server);
    if (group) {
      group.push(entry);
    } else {
      byServer.set(server, [entry]);
    }
  }
  const roots = [...byServer].flatMap(([server, hostEntries]) => {
    const lineage = hostEntries.map(({ agent }) => {
      const verdict = listedAgentVerdict(agent);
      return verdict ? { ...agent, parentPaneKey: verdict.childOf ?? null } : agent;
    });
    return flattenAgentRowLineage(lineage).filter((node) => node.depth === 0).map((node) => toRow(node, 0, server)).filter((row) => row !== null);
  });
  return { hostId, roots, live, offline: !connected, seenAt: info?.countsProvenAt };
}
function everyRow(roots) {
  return roots.flatMap((row) => [row, ...row.workers]);
}
var asTopLevel = (row) => ({ ...row, depth: 0, workers: [] });
var newestFirst = (a, b) => b.timeAt - a.timeAt;
function agentListSortRank(state) {
  return agentStatusGroup(state) === "done" ? AGENT_LIST_STATUS_RANK.done : AGENT_LIST_STATUS_RANK[state];
}
var compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
var byStatusThenRecent = (a, b) => agentListSortRank(a.dotState) - agentListSortRank(b.dotState) || newestFirst(a, b) || compareText(a.hostId, b.hostId) || compareText(a.key, b.key);
function rowNeedsYou(row) {
  return !row.stale && agentStatusGroup(row.dotState) === "needs-you";
}
function selectAgentsNeedingYou(input) {
  return input.hosts.flatMap((host) => everyRow(hostAgents(input, host.id).roots)).filter(rowNeedsYou).map(asTopLevel).sort(byStatusThenRecent);
}
var isActiveGroup = (state) => {
  const group = agentStatusGroup(state);
  return group === "needs-you" || group === "working";
};
function selectActiveAgents(input, reaching = () => false) {
  return input.hosts.flatMap((host) => everyRow(hostAgents(input, host.id).roots)).filter(
    (row) => row.stale ? reaching(row.hostId) && isActiveGroup(
      listedAgentVerdict(row.entry.agent)?.status ?? agentDotState(row.entry.agent, input.now)
    ) : isActiveGroup(row.dotState)
  ).map(asTopLevel).sort(byStatusThenRecent);
}

// mobile/src/agents/agent-list-model.ts
function agentRowWorkspaceKey({ hostId, entry }) {
  const server = agentExecutionHostId(entry) ?? entry.executionHostId ?? "local";
  return `${hostId}:${server}:${entry.workspaceIdentityKey ?? entry.worktreeId}`;
}
function groupRows(rows, keyOf) {
  const groups = /* @__PURE__ */ new Map();
  for (const row of rows) {
    const draft = keyOf(row);
    const group = groups.get(draft.key);
    if (group) {
      group.rows.push(row);
    } else {
      groups.set(draft.key, { ...draft, rows: [row] });
    }
  }
  return [...groups.values()];
}
function agentRowProjectKey({ hostId, entry }) {
  const server = agentExecutionHostId(entry) ?? entry.executionHostId ?? "local";
  return `${hostId}:${server}:${entry.repoId ?? splitWorktreeId(entry.worktreeId)?.repoId ?? entry.repo}`;
}
function sortByUrgencyThenRecent(drafts) {
  return drafts.map((group) => ({
    group,
    urgent: group.rows.some(rowNeedsYou) ? 0 : 1,
    latest: group.rows.reduce((latest, row) => Math.max(latest, row.timeAt), -Infinity)
  })).sort(
    (a, b) => a.urgent - b.urgent || b.latest - a.latest || compareText(a.group.hostId ?? "", b.group.hostId ?? "") || compareText(a.group.key, b.group.key)
  ).map(({ group }) => group);
}
var STATUS_SECTIONS = [
  "needs-you",
  "failed",
  "working",
  "done",
  "idle"
];
function filterWorkers(row, shown) {
  if (!row.workers.length) {
    return row;
  }
  const visibleDepth = [0];
  const workers = [];
  for (const worker of row.workers) {
    const parentDepth = visibleDepth[worker.depth - 1] ?? 0;
    const keep = shown(worker);
    const depth = keep ? parentDepth + 1 : parentDepth;
    visibleDepth[worker.depth] = depth;
    if (keep) {
      workers.push(depth === worker.depth ? worker : { ...worker, depth });
    }
  }
  return { ...row, workers };
}
function buildAgentList(input, options) {
  const { view } = options;
  const hosts = input.hosts.filter((host) => options.hostFilter === null || host.id === options.hostFilter).map((host) => hostAgents(input, host.id));
  const anyLive = hosts.some((host) => host.live);
  const nameDesktop = hosts.filter((host) => host.roots.length > 0).length > 1;
  const query = toComposedSearchQuery(foldSearchText(options.query.trim()));
  const isUnread = (row) => row.unread === true;
  const shown = (row) => !view.unreadOnly || isUnread(row) || row.unread === void 0 && !listedAgentVerdict(row.entry.agent) || row.workers.some(isUnread);
  const topLevel = (host, flat = false) => {
    if (query.lower) {
      return everyRow(host.roots).filter((row) => agentListEntryMatches(row.entry, query)).map(asTopLevel).filter(shown);
    }
    if (!view.showWorkers) {
      return everyRow(host.roots).filter((row) => {
        const verdict = listedAgentVerdict(row.entry.agent);
        return verdict ? !verdict.foldedChild : row.depth === 0 || rowNeedsYou(row);
      }).map(asTopLevel).filter(shown);
    }
    if (flat) {
      return everyRow(host.roots).map(asTopLevel).filter(shown);
    }
    const surfaced = host.roots.flatMap((root) => root.workers.filter(rowNeedsYou).map(asTopLevel));
    const rows2 = [...host.roots, ...surfaced];
    if (!view.unreadOnly) {
      return rows2;
    }
    return rows2.filter(shown).map((row) => filterWorkers(row, shown));
  };
  const section = (draft, kind2, footer, names) => ({
    ...draft,
    kind: kind2,
    rows: [...draft.rows].sort(byStatusThenRecent),
    footer,
    nameDesktop: names
  });
  if (query.lower) {
    const rows2 = hosts.flatMap((host) => topLevel(host));
    return {
      sections: rows2.length > 0 ? [section({ key: "search", rows: rows2 }, "search", "workspace", nameDesktop)] : [],
      anyLive,
      nameDesktop
    };
  }
  if (view.groupBy === "desktop") {
    const sections2 = hosts.flatMap((host) => {
      const rows2 = topLevel(host);
      if (rows2.length === 0 && host.live) {
        return [];
      }
      return [
        {
          ...section(
            { key: host.hostId, hostId: host.hostId, rows: rows2 },
            "desktop",
            "workspace",
            false
          ),
          ...host.live ? {} : { lastSeen: { offline: host.offline, at: host.seenAt } }
        }
      ];
    });
    return { sections: sections2, anyLive, nameDesktop };
  }
  if (view.groupBy === "status") {
    const live = hosts.filter((host) => host.live).flatMap((host) => topLevel(host, true));
    const sections2 = STATUS_SECTIONS.map(
      (kind2) => section(
        { key: kind2, rows: live.filter((row) => agentStatusGroup(row.dotState) === kind2) },
        kind2,
        "workspace",
        nameDesktop
      )
    ).filter((entry) => entry.rows.length > 0);
    for (const host of hosts) {
      const rows2 = host.live ? [] : topLevel(host);
      if (rows2.length > 0) {
        sections2.push({
          ...section(
            { key: host.hostId, hostId: host.hostId, rows: rows2 },
            "desktop",
            "workspace",
            false
          ),
          lastSeen: { offline: host.offline, at: host.seenAt }
        });
      }
    }
    return { sections: sections2, anyLive, nameDesktop };
  }
  const rows = hosts.flatMap((host) => topLevel(host));
  const drafts = view.groupBy === "workspace" ? groupRows(rows, (row) => ({
    key: agentRowWorkspaceKey(row),
    title: row.entry.workspaceName,
    hostId: row.hostId
  })) : view.groupBy === "project" ? groupRows(rows, (row) => ({
    key: agentRowProjectKey(row),
    title: row.entry.repo,
    hostId: row.hostId
  })) : groupRows(rows, (row) => {
    const label = formatAgentTypeLabel(row.entry.agent.agentType);
    return { key: label, title: label };
  });
  const kind = view.groupBy;
  const sections = sortByUrgencyThenRecent(drafts).map(
    (draft) => kind === "agent" ? section(draft, kind, "workspace", nameDesktop) : section(draft, kind, kind === "workspace" ? "agent" : "workspace", false)
  );
  return { sections, anyLive, nameDesktop };
}
function agentListRowsIn(sections) {
  const rows = /* @__PURE__ */ new Map();
  for (const section of sections) {
    for (const row of everyRow(section.rows)) {
      rows.set(row.key, row);
    }
  }
  return [...rows.values()];
}

// orca-agent-list-entry.ts
function summarizeAgentListHosts(input) {
  return input.hosts.map((host) => {
    const agents = hostAgents(input, host.id);
    const rows = everyRow(agents.roots);
    return {
      hostId: host.id,
      agents: rows.length,
      needsYou: rows.filter(rowNeedsYou).length,
      offline: agents.offline
    };
  });
}
