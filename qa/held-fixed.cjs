var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key2 of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key2) && key2 !== except)
        __defProp(to, key2, { get: () => from[key2], enumerable: !(desc = __getOwnPropDesc(from, key2)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/packages/process-host/dist/windows-command-line.js
var require_windows_command_line = __commonJS({
  "src/packages/process-host/dist/windows-command-line.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.WindowsCmdLineBreakError = void 0;
    exports2.quoteWindowsArgument = quoteWindowsArgument;
    exports2.quoteWindowsArgumentLikeLibuv = quoteWindowsArgumentLikeLibuv;
    exports2.quoteWindowsCmdArgument = quoteWindowsCmdArgument;
    exports2.parseWindowsCommandLine = parseWindowsCommandLine;
    exports2.validateWindowsCmdArguments = validateWindowsCmdArguments;
    exports2.buildWindowsCmdShimCommandLine = buildWindowsCmdShimCommandLine;
    exports2.isCmdInterpretedProgram = isCmdInterpretedProgram;
    function quoteWindows(value, escapePercent) {
      if (!(escapePercent ? /[\\"%]/ : /[\\"]/).test(value)) {
        return `"${value}"`;
      }
      let quoted = '"';
      let backslashes = 0;
      for (const char of value) {
        if (char === "\\") {
          backslashes += 1;
          continue;
        }
        if (char === '"') {
          quoted += `${"\\".repeat(backslashes * 2)}""`;
          backslashes = 0;
          continue;
        }
        if (escapePercent && char === "%") {
          quoted += `${"\\".repeat(backslashes * 2)}"^%"`;
          backslashes = 0;
          continue;
        }
        quoted += `${"\\".repeat(backslashes)}${char}`;
        backslashes = 0;
      }
      return `${quoted}${"\\".repeat(backslashes * 2)}"`;
    }
    function quoteWindowsArgument(value) {
      return quoteWindows(value, false);
    }
    function quoteWindowsArgumentLikeLibuv(value) {
      if (value === "") {
        return '""';
      }
      if (!/[ \t"]/.test(value)) {
        return value;
      }
      if (!/["\\]/.test(value)) {
        return `"${value}"`;
      }
      let quoted = '"';
      let backslashes = 0;
      for (const char of value) {
        if (char === "\\") {
          backslashes += 1;
          continue;
        }
        quoted += char === '"' ? `${"\\".repeat(backslashes * 2 + 1)}"` : `${"\\".repeat(backslashes)}${char}`;
        backslashes = 0;
      }
      return `${quoted}${"\\".repeat(backslashes * 2)}"`;
    }
    var CMD_ACTIVE_OR_NON_ASCII = /[^!-~]|[&|<>^%!(),;=]/;
    function quoteWindowsCmdArgument(value) {
      const quotes = value.split('"').length - 1;
      if (quotes > 0 && quotes % 2 === 0 && !CMD_ACTIVE_OR_NON_ASCII.test(value)) {
        return quoteWindowsArgumentLikeLibuv(value);
      }
      return quoteWindows(value, true);
    }
    function parseWindowsCommandLine(line) {
      const argv = [];
      let current = "";
      let quoted = false;
      let started = false;
      let index = 0;
      while (index < line.length) {
        const char = line.charAt(index);
        if (!started && /[ \t]/.test(char)) {
          index += 1;
          continue;
        }
        started = true;
        if (char === "\\") {
          let backslashes = 0;
          while (line[index] === "\\") {
            backslashes += 1;
            index += 1;
          }
          if (line[index] === '"') {
            current += "\\".repeat(Math.floor(backslashes / 2));
            if (backslashes % 2 === 1) {
              current += '"';
              index += 1;
            }
          } else {
            current += "\\".repeat(backslashes);
          }
          continue;
        }
        if (char === '"') {
          if (quoted && line[index + 1] === '"') {
            current += '"';
            index += 2;
            continue;
          }
          quoted = !quoted;
          index += 1;
          continue;
        }
        if (!quoted && /[ \t]/.test(char)) {
          argv.push(current);
          current = "";
          started = false;
          index += 1;
          continue;
        }
        current += char;
        index += 1;
      }
      if (started) {
        argv.push(current);
      }
      return argv;
    }
    var WindowsCmdLineBreakError = class extends Error {
      constructor() {
        super("cmd.exe cannot receive an argument containing a line break");
        this.name = "WindowsCmdLineBreakError";
      }
    };
    exports2.WindowsCmdLineBreakError = WindowsCmdLineBreakError;
    function validateWindowsCmdArguments(values) {
      for (const value of values) {
        if (/[\r\n]/.test(value)) {
          throw new WindowsCmdLineBreakError();
        }
      }
    }
    function buildWindowsCmdShimCommandLine(program, args) {
      validateWindowsCmdArguments([program, ...args]);
      const inner = [program, ...args].map(quoteWindowsCmdArgument).join(" ");
      return `/d /v:off /s /c "${inner}"`;
    }
    var CMD_INTERPRETED_EXTENSIONS = [".cmd", ".bat"];
    function isCmdInterpretedProgram(program) {
      const lower = program.toLowerCase();
      return CMD_INTERPRETED_EXTENSIONS.some((extension) => lower.endsWith(extension));
    }
  }
});

// src/packages/process-host/dist/windows-cmd-shim-parser.js
var require_windows_cmd_shim_parser = __commonJS({
  "src/packages/process-host/dist/windows-cmd-shim-parser.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.parseWindowsCmdShim = parseWindowsCmdShim;
    var node_path_1 = require("node:path");
    var DP0 = String.raw`(?:%~dp0|%dp0%)\\?`;
    var DP0_NODE_EXE = `"${DP0}node\\.exe"`;
    var dp0Path = (group) => `"${DP0}(?<${group}>[^"\\r\\n]+)"`;
    var ECHO_OFF = String.raw`@echo off\n`;
    var FIND_DP0 = String.raw`GOTO start\n:find_dp0\nSET dp0=%~dp0\nEXIT /b\n:start\nSETLOCAL\nCALL :find_dp0\n`;
    var NODE_PATH_BLOCK = String.raw`(?:@IF NOT DEFINED NODE_PATH \(\n@SET "NODE_PATH=(?<nodePath>[^"\r\n]*)"\n\) ELSE \(\n@SET "NODE_PATH=(?<nodePathElse>[^"\r\n]*)"\n\)\n)?`;
    var PATHEXT_STRIP = String.raw`SET PATHEXT=%PATHEXT:;\.JS;=;%`;
    var NPM_PROG_NODE_SHIM = new RegExp(String.raw`^${ECHO_OFF}${FIND_DP0}IF EXIST ${DP0_NODE_EXE} \(\nSET "_prog=${DP0}node\.exe"\n\) ELSE \(\nSET "_prog=node"\n${PATHEXT_STRIP}\n\)\nendLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & "%_prog%" +${dp0Path("script")} +%\*$`, "i");
    var BRANCHED_NODE_SHIM = new RegExp(String.raw`^(?:@SETLOCAL\n)?${NODE_PATH_BLOCK}@?IF EXIST ${DP0_NODE_EXE} \(\n${DP0_NODE_EXE} +${dp0Path("script")} +%\*\n\) ELSE \(\n(?:@?SETLOCAL\n)?@?${PATHEXT_STRIP}\nnode +${dp0Path("scriptElse")} +%\*\n\)$`, "i");
    var NPM_DIRECT_SHIM = new RegExp(String.raw`^${ECHO_OFF}(?:${FIND_DP0})?${dp0Path("target")} +%\*$`, "i");
    var PNPM_DIRECT_SHIM = new RegExp(String.raw`^(?:@SETLOCAL\n)?@?${dp0Path("target")} +%\*$`, "i");
    var UNSAFE_SHIM_PATH = /[%^&|<>":\r\n]/;
    function isPlainRelativePath(spelled) {
      return !UNSAFE_SHIM_PATH.test(spelled) && !node_path_1.win32.isAbsolute(spelled);
    }
    function canonicalize(contents) {
      return contents.replace(/^\uFEFF/, "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0).join("\n");
    }
    function parseWindowsCmdShim(contents) {
      const canonical = canonicalize(contents);
      const prog = NPM_PROG_NODE_SHIM.exec(canonical)?.groups;
      if (prog?.script) {
        return isPlainRelativePath(prog.script) ? { kind: "node", script: prog.script } : null;
      }
      const branched = BRANCHED_NODE_SHIM.exec(canonical)?.groups;
      if (branched?.script) {
        if (branched.script !== branched.scriptElse || !isPlainRelativePath(branched.script)) {
          return null;
        }
        const nodePath = branched.nodePath;
        if (nodePath === void 0) {
          return { kind: "node", script: branched.script };
        }
        if (nodePath.includes("%") || branched.nodePathElse !== `${nodePath};%NODE_PATH%`) {
          return null;
        }
        return { kind: "node", script: branched.script, nodePathPrefix: nodePath };
      }
      for (const pattern of [NPM_DIRECT_SHIM, PNPM_DIRECT_SHIM]) {
        const target = pattern.exec(canonical)?.groups?.target;
        if (target) {
          return isPlainRelativePath(target) ? { kind: "direct", target } : null;
        }
      }
      return null;
    }
  }
});

// src/packages/process-host/dist/windows-cmd-shim-resolution.js
var require_windows_cmd_shim_resolution = __commonJS({
  "src/packages/process-host/dist/windows-cmd-shim-resolution.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.parseWindowsCmdShim = void 0;
    exports2.resolveWindowsCmdShim = resolveWindowsCmdShim;
    exports2.resolveWindowsCmdShimAsync = resolveWindowsCmdShimAsync;
    var node_fs_1 = require("node:fs");
    var promises_1 = require("node:fs/promises");
    var node_path_1 = require("node:path");
    var windows_cmd_shim_parser_1 = require_windows_cmd_shim_parser();
    Object.defineProperty(exports2, "parseWindowsCmdShim", { enumerable: true, get: function() {
      return windows_cmd_shim_parser_1.parseWindowsCmdShim;
    } });
    var DISABLE_FLAG = "ORCA_DISABLE_CMD_SHIM_RESOLUTION";
    var MAX_SHIM_BYTES = 64 * 1024;
    var DIRECT_TARGET_EXTENSIONS = [".exe", ".com"];
    var parseCache = /* @__PURE__ */ new Map();
    var PARSE_CACHE_LIMIT = 256;
    var nodeCache = /* @__PURE__ */ new Map();
    var pendingNodeProbes = /* @__PURE__ */ new Map();
    var NODE_CACHE_LIMIT = 256;
    function statFile(path6) {
      try {
        const stats = (0, node_fs_1.statSync)(path6);
        return stats.isFile() ? stats : null;
      } catch {
        return null;
      }
    }
    async function statFileAsync(path6) {
      try {
        const stats = await (0, promises_1.stat)(path6);
        return stats.isFile() ? stats : null;
      } catch {
        return null;
      }
    }
    function storeParsedShim(program, stats, parsed) {
      if (parseCache.size >= PARSE_CACHE_LIMIT) {
        parseCache.clear();
      }
      parseCache.set(program, { mtimeMs: stats.mtimeMs, size: stats.size, parsed });
      return parsed;
    }
    function readParsedShim(program) {
      const stats = statFile(program);
      if (!stats || stats.size > MAX_SHIM_BYTES) {
        return null;
      }
      const cached2 = parseCache.get(program);
      if (cached2 && cached2.mtimeMs === stats.mtimeMs && cached2.size === stats.size) {
        return cached2.parsed;
      }
      let contents;
      try {
        contents = (0, node_fs_1.readFileSync)(program, "utf8");
      } catch {
        return null;
      }
      return storeParsedShim(program, stats, (0, windows_cmd_shim_parser_1.parseWindowsCmdShim)(contents));
    }
    async function readParsedShimAsync(program) {
      const stats = await statFileAsync(program);
      if (!stats || stats.size > MAX_SHIM_BYTES) {
        return null;
      }
      const cached2 = parseCache.get(program);
      if (cached2 && cached2.mtimeMs === stats.mtimeMs && cached2.size === stats.size) {
        return cached2.parsed;
      }
      let contents;
      try {
        contents = await (0, promises_1.readFile)(program, "utf8");
      } catch {
        return null;
      }
      return storeParsedShim(program, stats, (0, windows_cmd_shim_parser_1.parseWindowsCmdShim)(contents));
    }
    function firstEnvKey(env, name) {
      const lower = name.toLowerCase();
      let winner;
      for (const key2 of Object.keys(env)) {
        if (key2.toLowerCase() === lower && env[key2] !== void 0 && (winner === void 0 || key2 < winner)) {
          winner = key2;
        }
      }
      return winner;
    }
    var DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC";
    function shimNodeLookupInputs(directory, env) {
      const pathKey2 = firstEnvKey(env, "PATH");
      const pathValue = (pathKey2 ? env[pathKey2] : void 0) ?? "";
      const pathExtKey = firstEnvKey(env, "PATHEXT");
      const pathExtValue = (pathExtKey ? env[pathExtKey] : void 0) || DEFAULT_PATHEXT;
      return { pathValue, pathExtValue, key: `${directory}
${pathValue}
${pathExtValue}` };
    }
    function parsePathextExtensions(pathExtValue) {
      return pathExtValue.split(";").map((extension) => extension.trim().toLowerCase()).filter((extension) => extension.startsWith("."));
    }
    function absoluteWindowsPathEntries(pathValue) {
      const entries = [];
      for (const entry of pathValue.split(";")) {
        const trimmed = entry.trim().replace(/^"(.*)"$/, "$1");
        if (trimmed && node_path_1.win32.isAbsolute(trimmed)) {
          entries.push(trimmed);
        }
      }
      return entries;
    }
    function storeNodeCache(key2, resolved3) {
      if (nodeCache.size >= NODE_CACHE_LIMIT) {
        nodeCache.clear();
      }
      nodeCache.set(key2, resolved3);
      return resolved3;
    }
    function resolveShimNode(directory, env) {
      const { pathValue, pathExtValue, key: key2 } = shimNodeLookupInputs(directory, env);
      const cached2 = nodeCache.get(key2);
      if (cached2 !== void 0 && (cached2 === null || statFile(cached2))) {
        return cached2;
      }
      return storeNodeCache(key2, probeShimNode(directory, pathValue, pathExtValue));
    }
    async function resolveShimNodeAsync(directory, env) {
      const { pathValue, pathExtValue, key: key2 } = shimNodeLookupInputs(directory, env);
      const pending4 = pendingNodeProbes.get(key2);
      if (pending4) {
        return pending4;
      }
      const cached2 = nodeCache.get(key2);
      if (cached2 !== void 0 && (cached2 === null || await statFileAsync(cached2))) {
        return cached2;
      }
      const existing = pendingNodeProbes.get(key2);
      if (existing) {
        return existing;
      }
      const probe = probeShimNodeAsync(directory, pathValue, pathExtValue).then((resolved3) => storeNodeCache(key2, resolved3)).finally(() => {
        if (pendingNodeProbes.get(key2) === probe) {
          pendingNodeProbes.delete(key2);
        }
      });
      pendingNodeProbes.set(key2, probe);
      return probe;
    }
    function probeShimNode(directory, pathValue, pathExtValue) {
      const sibling = node_path_1.win32.join(directory, "node.exe");
      if (statFile(sibling)) {
        return sibling;
      }
      const extensions = parsePathextExtensions(pathExtValue);
      for (const entry of absoluteWindowsPathEntries(pathValue)) {
        for (const extension of extensions) {
          const candidate = node_path_1.win32.join(entry, `node${extension}`);
          if (!statFile(candidate)) {
            continue;
          }
          return extension === ".exe" ? candidate : null;
        }
      }
      return null;
    }
    async function probeShimNodeAsync(directory, pathValue, pathExtValue) {
      const sibling = node_path_1.win32.join(directory, "node.exe");
      if (await statFileAsync(sibling)) {
        return sibling;
      }
      const extensions = parsePathextExtensions(pathExtValue);
      for (const entry of absoluteWindowsPathEntries(pathValue)) {
        for (const extension of extensions) {
          const candidate = node_path_1.win32.join(entry, `node${extension}`);
          if (!await statFileAsync(candidate)) {
            continue;
          }
          return extension === ".exe" ? candidate : null;
        }
      }
      return null;
    }
    function withNodePath(env, prefix) {
      const key2 = firstEnvKey(env, "NODE_PATH") ?? "NODE_PATH";
      const existing = env[key2];
      return { ...env, [key2]: existing ? `${prefix};${existing}` : prefix };
    }
    function isShimResolutionDisabled(env) {
      const disableKey = firstEnvKey(env, DISABLE_FLAG);
      return Boolean(disableKey && env[disableKey]);
    }
    function hasDirectTargetExtension(target) {
      const lower = target.toLowerCase();
      return DIRECT_TARGET_EXTENSIONS.some((extension) => lower.endsWith(extension));
    }
    function resolveWindowsCmdShim(program, env) {
      if (isShimResolutionDisabled(env) || !node_path_1.win32.isAbsolute(program)) {
        return null;
      }
      const parsed = readParsedShim(program);
      if (!parsed) {
        return null;
      }
      const directory = node_path_1.win32.dirname(program);
      if (parsed.kind === "direct") {
        const target = node_path_1.win32.resolve(directory, parsed.target);
        if (!hasDirectTargetExtension(target)) {
          return null;
        }
        return statFile(target) ? { program: target, prefixArgs: [] } : null;
      }
      const script = node_path_1.win32.resolve(directory, parsed.script);
      if (!statFile(script)) {
        return null;
      }
      const node = resolveShimNode(directory, env);
      if (!node) {
        return null;
      }
      return {
        program: node,
        prefixArgs: [script],
        ...parsed.nodePathPrefix ? { env: withNodePath(env, parsed.nodePathPrefix) } : {}
      };
    }
    async function resolveWindowsCmdShimAsync(program, env) {
      if (isShimResolutionDisabled(env) || !node_path_1.win32.isAbsolute(program)) {
        return null;
      }
      const parsed = await readParsedShimAsync(program);
      if (!parsed) {
        return null;
      }
      const directory = node_path_1.win32.dirname(program);
      if (parsed.kind === "direct") {
        const target = node_path_1.win32.resolve(directory, parsed.target);
        if (!hasDirectTargetExtension(target)) {
          return null;
        }
        return await statFileAsync(target) ? { program: target, prefixArgs: [] } : null;
      }
      const script = node_path_1.win32.resolve(directory, parsed.script);
      if (!await statFileAsync(script)) {
        return null;
      }
      const node = await resolveShimNodeAsync(directory, env);
      if (!node) {
        return null;
      }
      return {
        program: node,
        prefixArgs: [script],
        ...parsed.nodePathPrefix ? { env: withNodePath(env, parsed.nodePathPrefix) } : {}
      };
    }
  }
});

// src/packages/process-host/dist/native-executable-resolution.js
var require_native_executable_resolution = __commonJS({
  "src/packages/process-host/dist/native-executable-resolution.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.nativeExecutableResolver = exports2.NativeExecutableResolver = void 0;
    var node_fs_1 = require("node:fs");
    var promises_1 = require("node:fs/promises");
    var node_path_1 = require("node:path");
    var NATIVE_LOOKUP = /* @__PURE__ */ Symbol("native lookup required");
    function stamp(stats) {
      return [stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs, stats.mode].join(":");
    }
    function statFailure(error) {
      return error && typeof error === "object" && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR") ? null : NATIVE_LOOKUP;
    }
    function probeSync(file) {
      let stats;
      try {
        stats = (0, node_fs_1.statSync)(file);
      } catch (error) {
        return statFailure(error);
      }
      if (!stats.isFile()) {
        return NATIVE_LOOKUP;
      }
      try {
        (0, node_fs_1.accessSync)(file, node_fs_1.constants.X_OK);
        return stamp(stats);
      } catch {
        return NATIVE_LOOKUP;
      }
    }
    async function probeAsync(file) {
      let stats;
      try {
        stats = await (0, promises_1.stat)(file);
      } catch (error) {
        return statFailure(error);
      }
      if (!stats.isFile()) {
        return NATIVE_LOOKUP;
      }
      try {
        await (0, promises_1.access)(file, node_fs_1.constants.X_OK);
        return stamp(stats);
      } catch {
        return NATIVE_LOOKUP;
      }
    }
    var NativeExecutableResolver = class {
      platform;
      now;
      entries = /* @__PURE__ */ new Map();
      pending = /* @__PURE__ */ new Map();
      constructor(platform = process.platform, now = () => performance.now()) {
        this.platform = platform;
        this.now = now;
      }
      key(program, env) {
        const path6 = env.PATH;
        return this.platform === "darwin" && program.length > 0 && !program.includes("/") && !program.includes("\0") && typeof path6 === "string" && path6.length > 0 && path6.split(":").every((entry) => node_path_1.posix.isAbsolute(entry)) ? JSON.stringify([program, path6]) : null;
      }
      store(key2, entry) {
        if (!this.entries.has(key2) && this.entries.size >= 512) {
          const oldest = this.entries.keys().next().value;
          if (oldest !== void 0) {
            this.entries.delete(oldest);
          }
        }
        this.entries.set(key2, entry);
      }
      *lookup(program, path6, key2) {
        const native = { program, file: program };
        if (key2 === null) {
          return native;
        }
        let previous = this.entries.get(key2);
        if (previous && previous.expiresAt <= this.now()) {
          this.entries.delete(key2);
          previous = void 0;
        }
        if (previous?.file === null) {
          return native;
        }
        if (previous?.file) {
          const validated = yield previous.file;
          if (this.entries.get(key2) !== previous || previous.file === null) {
            return native;
          }
          if (validated === previous.stamp) {
            return { program, file: previous.file, key: key2, entry: previous };
          }
          this.entries.delete(key2);
          previous = void 0;
        }
        for (const directory of path6.split(":")) {
          const file = `${directory}/${program}`;
          const found = yield file;
          if (found === NATIVE_LOOKUP) {
            return native;
          }
          if (found !== null) {
            if (this.entries.get(key2) !== previous) {
              return native;
            }
            const entry = { file, stamp: found, expiresAt: this.now() + 3e4 };
            this.store(key2, entry);
            return { program, file, key: key2, entry };
          }
        }
        if (this.entries.get(key2) === previous) {
          this.entries.delete(key2);
        }
        return native;
      }
      resolve(program, env = process.env) {
        const walk = this.lookup(program, env.PATH, this.key(program, env));
        let step = walk.next();
        while (!step.done) {
          step = walk.next(probeSync(step.value));
        }
        return step.value;
      }
      resolveAsync(program, env = process.env) {
        const key2 = this.key(program, env);
        const path6 = env.PATH;
        if (key2 !== null) {
          const pending4 = this.pending.get(key2);
          if (pending4) {
            return pending4;
          }
        }
        const lookup = async () => {
          const walk = this.lookup(program, path6, key2);
          let step = walk.next();
          while (!step.done) {
            step = walk.next(await probeAsync(step.value));
          }
          return step.value;
        };
        const result = lookup();
        if (key2 !== null) {
          if (this.pending.size >= 512) {
            const oldest = this.pending.keys().next().value;
            if (oldest !== void 0) {
              this.pending.delete(oldest);
            }
          }
          this.pending.set(key2, result);
          const cleanup = () => {
            if (this.pending.get(key2) === result) {
              this.pending.delete(key2);
            }
          };
          void result.then(cleanup, cleanup);
        }
        return result;
      }
      file(selection, env = process.env) {
        const { key: key2, entry } = selection;
        return key2 && entry && (key2 !== JSON.stringify([selection.program, env.PATH]) || entry.expiresAt <= this.now() || this.entries.get(key2) !== entry || entry.file === null) ? selection.program : selection.file;
      }
      nativeFallbackStarted(selection) {
        if (selection.key && this.entries.get(selection.key) === selection.entry && selection.entry) {
          selection.entry.file = null;
        }
      }
    };
    exports2.NativeExecutableResolver = NativeExecutableResolver;
    exports2.nativeExecutableResolver = new NativeExecutableResolver();
  }
});

// src/packages/process-host/dist/windows-system-binary.js
var require_windows_system_binary = __commonJS({
  "src/packages/process-host/dist/windows-system-binary.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.windowsSystemRoot = windowsSystemRoot;
    exports2.windowsComSpec = windowsComSpec;
    exports2.windowsPowerShellPath = windowsPowerShellPath3;
    exports2.windowsSystem32Binary = windowsSystem32Binary11;
    var node_path_1 = require("node:path");
    var WINDOWS_DRIVE_PREFIX = /^[a-z]:[\\/]/i;
    function readCaseInsensitiveEnv(env, lowerKey) {
      if (!env) {
        return void 0;
      }
      for (const [key2, value] of Object.entries(env)) {
        if (key2.toLowerCase() === lowerKey && typeof value === "string") {
          const trimmed = value.trim();
          if (trimmed) {
            return trimmed;
          }
        }
      }
      return void 0;
    }
    function driveRootedOrUndefined(value) {
      const trimmed = value?.trim();
      return trimmed && WINDOWS_DRIVE_PREFIX.test(trimmed) ? trimmed : void 0;
    }
    function windowsSystemRoot(env = process.env, fallbackEnv) {
      return driveRootedOrUndefined(readCaseInsensitiveEnv(env, "systemroot")) ?? driveRootedOrUndefined(readCaseInsensitiveEnv(env, "windir")) ?? driveRootedOrUndefined(readCaseInsensitiveEnv(fallbackEnv, "systemroot")) ?? driveRootedOrUndefined(readCaseInsensitiveEnv(fallbackEnv, "windir")) ?? "C:\\Windows";
    }
    function windowsComSpec(env = process.env, fallbackEnv) {
      const candidate = readCaseInsensitiveEnv(env, "comspec") ?? readCaseInsensitiveEnv(fallbackEnv, "comspec");
      if (candidate && WINDOWS_DRIVE_PREFIX.test(candidate)) {
        return candidate;
      }
      return node_path_1.win32.join(windowsSystemRoot(env, fallbackEnv), "System32", "cmd.exe");
    }
    function windowsPowerShellPath3(env = process.env) {
      return node_path_1.win32.join(windowsSystemRoot(env), "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    }
    function windowsSystem32Binary11(fileName, env = process.env) {
      return node_path_1.win32.join(windowsSystemRoot(env), "System32", fileName);
    }
  }
});

// src/packages/process-host/dist/windows-path-probe-async.js
var require_windows_path_probe_async = __commonJS({
  "src/packages/process-host/dist/windows-path-probe-async.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.normalizeWindowsDirKey = normalizeWindowsDirKey;
    exports2.searchWindowsPathDirectories = searchWindowsPathDirectories;
    exports2.defaultIsFileAsync = defaultIsFileAsync;
    exports2.probeCandidateAsync = probeCandidateAsync;
    var promises_1 = require("node:fs/promises");
    var node_path_1 = require("node:path");
    var windows_system_binary_1 = require_windows_system_binary();
    var MAX_STALLED_DIRECTORY_PROBES = 2;
    function normalizeWindowsDirKey(dir) {
      const normalized = node_path_1.win32.normalize(dir).replace(/[\\/]+$/, "").toLowerCase();
      return normalized || dir.toLowerCase();
    }
    function searchWindowsPathDirectories(pathValue, env) {
      const dirs = [];
      const seen = /* @__PURE__ */ new Set();
      for (const rawEntry of pathValue.split(";")) {
        const trimmed = rawEntry.trim().replace(/^"(.*)"$/, "$1");
        if (!trimmed || !node_path_1.win32.isAbsolute(trimmed)) {
          continue;
        }
        const key2 = normalizeWindowsDirKey(trimmed);
        if (!seen.has(key2)) {
          seen.add(key2);
          dirs.push(trimmed);
        }
      }
      const system32Dir = node_path_1.win32.join((0, windows_system_binary_1.windowsSystemRoot)(env), "System32");
      if (!seen.has(normalizeWindowsDirKey(system32Dir))) {
        dirs.push(system32Dir);
      }
      return dirs;
    }
    var stalledDirectories = /* @__PURE__ */ new Set();
    var activeDirectoryProbes = /* @__PURE__ */ new Map();
    var slotWaiters = [];
    async function defaultIsFileAsync(filePath) {
      try {
        return (await (0, promises_1.stat)(filePath)).isFile();
      } catch (error) {
        const code = error instanceof Error && "code" in error ? error.code : void 0;
        if (code === "ENOENT" || code === "ENOTDIR") {
          return false;
        }
        try {
          return !(await (0, promises_1.lstat)(filePath)).isDirectory();
        } catch {
          return false;
        }
      }
    }
    async function probeCandidateAsync(filePath, dirKey, isFile, probeTimeoutMs) {
      while (true) {
        if (stalledDirectories.has(dirKey)) {
          return "timeout";
        }
        const active = activeDirectoryProbes.get(dirKey);
        if (active) {
          await active;
          continue;
        }
        if (stalledDirectories.size >= MAX_STALLED_DIRECTORY_PROBES) {
          return "timeout";
        }
        if (activeDirectoryProbes.size + stalledDirectories.size >= MAX_STALLED_DIRECTORY_PROBES) {
          await new Promise((resolve8) => {
            slotWaiters.push(resolve8);
          });
          if (activeDirectoryProbes.has(dirKey) || stalledDirectories.has(dirKey) || stalledDirectories.size >= MAX_STALLED_DIRECTORY_PROBES) {
            slotWaiters.shift()?.();
          }
          continue;
        }
        break;
      }
      let releaseGate;
      const gate = new Promise((resolve8) => {
        releaseGate = resolve8;
      });
      activeDirectoryProbes.set(dirKey, gate);
      let timer;
      try {
        let probePromise;
        try {
          probePromise = Promise.resolve(isFile(filePath));
        } catch {
          return "missing";
        }
        return await new Promise((resolve8) => {
          let settled = false;
          const finish = (outcome) => {
            if (settled) {
              return;
            }
            settled = true;
            clearTimeout(timer);
            resolve8(outcome);
          };
          timer = setTimeout(() => {
            stalledDirectories.add(dirKey);
            const clearStalled = () => {
              stalledDirectories.delete(dirKey);
              slotWaiters.shift()?.();
            };
            void probePromise.then(clearStalled, clearStalled);
            finish("timeout");
          }, probeTimeoutMs);
          timer.unref?.();
          probePromise.then((exists) => finish(exists ? "found" : "missing"), () => finish("missing"));
        });
      } finally {
        clearTimeout(timer);
        activeDirectoryProbes.delete(dirKey);
        releaseGate();
        slotWaiters.shift()?.();
      }
    }
  }
});

// src/packages/process-host/dist/windows-path-executable.js
var require_windows_path_executable = __commonJS({
  "src/packages/process-host/dist/windows-path-executable.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.clearWindowsPathExecutableCache = clearWindowsPathExecutableCache;
    exports2.isBareWindowsExecutable = isBareWindowsExecutable2;
    exports2.resolveWindowsPathExecutableIfPresent = resolveWindowsPathExecutableIfPresent;
    exports2.resolveWindowsPathExecutable = resolveWindowsPathExecutable3;
    exports2.resolveWindowsPathExecutableDetailedAsync = resolveWindowsPathExecutableDetailedAsync;
    exports2.resolveWindowsPathExecutableIfPresentAsync = resolveWindowsPathExecutableIfPresentAsync;
    exports2.resolveWindowsPathExecutableAsync = resolveWindowsPathExecutableAsync3;
    var node_fs_1 = require("node:fs");
    var node_path_1 = require("node:path");
    var windows_path_probe_async_1 = require_windows_path_probe_async();
    var windows_system_binary_1 = require_windows_system_binary();
    var LIBUV_WINDOWS_EXTENSIONS = [".com", ".exe"];
    var CMD_SHIM_EXTENSIONS = [".cmd", ".bat"];
    var CACHE_LIMIT3 = 256;
    var POSITIVE_CACHE_TTL_MS = 5e3;
    var NEGATIVE_CACHE_TTL_MS = 5e3;
    var DEFAULT_PROBE_TIMEOUT_MS = 3e3;
    var executableCache = /* @__PURE__ */ new Map();
    var inFlightAsync = /* @__PURE__ */ new Map();
    var cacheGeneration = 0;
    function clearWindowsPathExecutableCache() {
      cacheGeneration += 1;
      executableCache.clear();
      inFlightAsync.clear();
    }
    function pruneExecutableCache(now) {
      for (const [key2, entry] of executableCache) {
        if (now >= entry.expiresAt) {
          executableCache.delete(key2);
        }
      }
      if (executableCache.size >= CACHE_LIMIT3) {
        executableCache.clear();
      }
    }
    function firstEnvKey(env, name) {
      const lower = name.toLowerCase();
      return Object.keys(env).find((key2) => key2.toLowerCase() === lower && env[key2] !== void 0);
    }
    function resolveEffectivePathValue(env) {
      const pathKey2 = firstEnvKey(env, "PATH");
      const fallbackPathKey = pathKey2 ? void 0 : firstEnvKey(process.env, "PATH");
      return (pathKey2 ? env[pathKey2] : fallbackPathKey ? process.env[fallbackPathKey] : void 0) ?? "";
    }
    function storeExecutableCache(cacheKey2, resolved3, now) {
      if (executableCache.size >= CACHE_LIMIT3) {
        pruneExecutableCache(now);
      }
      executableCache.set(cacheKey2, {
        resolved: resolved3,
        expiresAt: now + (resolved3 !== null ? POSITIVE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS)
      });
    }
    function defaultIsFile(filePath) {
      try {
        return (0, node_fs_1.statSync)(filePath).isFile();
      } catch (error) {
        const code = error instanceof Error && "code" in error ? error.code : void 0;
        if (code === "ENOENT" || code === "ENOTDIR") {
          return false;
        }
        try {
          return !(0, node_fs_1.lstatSync)(filePath).isDirectory();
        } catch {
          return false;
        }
      }
    }
    function isBareWindowsExecutable2(program) {
      return program.length > 0 && !program.includes("/") && !program.includes("\\") && !program.includes(":") && !program.includes("\0");
    }
    function candidateNames(program) {
      const lower = program.toLowerCase();
      if ([...LIBUV_WINDOWS_EXTENSIONS, ...CMD_SHIM_EXTENSIONS].some((ext) => lower.endsWith(ext))) {
        return [program];
      }
      return LIBUV_WINDOWS_EXTENSIONS.map((ext) => `${program}${ext}`);
    }
    function probeWindowsPath(program, pathValue, env, isFile) {
      const names = candidateNames(program);
      for (const dir of (0, windows_path_probe_async_1.searchWindowsPathDirectories)(pathValue, env)) {
        for (const name of names) {
          const candidate = node_path_1.win32.join(dir, name);
          if (isFile(candidate)) {
            return candidate;
          }
        }
      }
      return null;
    }
    async function probeWindowsPathAsync(program, pathValue, env, isFile, probeTimeoutMs) {
      const names = candidateNames(program);
      let timedOut = false;
      for (const dir of (0, windows_path_probe_async_1.searchWindowsPathDirectories)(pathValue, env)) {
        const dirKey = (0, windows_path_probe_async_1.normalizeWindowsDirKey)(dir);
        for (const name of names) {
          const candidate = node_path_1.win32.join(dir, name);
          const outcome = await (0, windows_path_probe_async_1.probeCandidateAsync)(candidate, dirKey, isFile, probeTimeoutMs);
          if (outcome === "found") {
            return { resolved: candidate, timedOut };
          }
          if (outcome === "timeout") {
            timedOut = true;
            break;
          }
        }
      }
      return { resolved: null, timedOut };
    }
    function resolveWindowsPathExecutableIfPresent(program, env = process.env, platform = process.platform, isFile = defaultIsFile, options) {
      if (platform !== "win32" || !isBareWindowsExecutable2(program)) {
        return program;
      }
      const pathValue = resolveEffectivePathValue(env);
      const systemRootValue = (0, windows_system_binary_1.windowsSystemRoot)(env);
      const useCache = options?.cache ?? isFile === defaultIsFile;
      const now = useCache ? options?.now ? options.now() : Date.now() : 0;
      const cacheKey2 = useCache ? `${program}\0${pathValue}\0${systemRootValue}` : "";
      if (useCache) {
        const cached2 = executableCache.get(cacheKey2);
        if (cached2 !== void 0) {
          if (now < cached2.expiresAt) {
            if (cached2.resolved === null) {
              return null;
            }
            if (isFile(cached2.resolved)) {
              return cached2.resolved;
            }
          }
          executableCache.delete(cacheKey2);
        }
      }
      const resolved3 = probeWindowsPath(program, pathValue, env, isFile);
      if (useCache) {
        cacheGeneration += 1;
        storeExecutableCache(cacheKey2, resolved3, now);
      }
      return resolved3;
    }
    function resolveWindowsPathExecutable3(program, env = process.env, platform = process.platform, isFile = defaultIsFile, options) {
      const resolved3 = resolveWindowsPathExecutableIfPresent(program, env, platform, isFile, options);
      return resolved3 ?? (0, windows_system_binary_1.windowsSystem32Binary)(program, env);
    }
    async function resolveWindowsPathExecutableDetailedAsync(program, env = process.env, platform = process.platform, isFile = windows_path_probe_async_1.defaultIsFileAsync, options) {
      if (platform !== "win32" || !isBareWindowsExecutable2(program)) {
        return { resolved: program, timedOut: false };
      }
      const pathValue = resolveEffectivePathValue(env);
      const systemRootValue = (0, windows_system_binary_1.windowsSystemRoot)(env);
      const useCache = options?.cache ?? isFile === windows_path_probe_async_1.defaultIsFileAsync;
      const now = useCache ? options?.now ? options.now() : Date.now() : 0;
      const cacheKey2 = useCache ? `${program}\0${pathValue}\0${systemRootValue}` : "";
      const probeTimeoutMs = options?.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
      if (useCache) {
        const pending4 = inFlightAsync.get(cacheKey2);
        if (pending4) {
          return pending4;
        }
      }
      const startGeneration = cacheGeneration;
      const run = async () => {
        if (useCache) {
          const cached2 = executableCache.get(cacheKey2);
          if (cached2 !== void 0) {
            if (now < cached2.expiresAt) {
              if (cached2.resolved === null) {
                return { resolved: null, timedOut: false };
              }
              const cachedDirKey = (0, windows_path_probe_async_1.normalizeWindowsDirKey)(node_path_1.win32.dirname(cached2.resolved));
              const outcome = await (0, windows_path_probe_async_1.probeCandidateAsync)(cached2.resolved, cachedDirKey, isFile, probeTimeoutMs);
              if (outcome === "found") {
                return { resolved: cached2.resolved, timedOut: false };
              }
              if (outcome === "timeout") {
                return { resolved: cached2.resolved, timedOut: true };
              }
            }
            if (cacheGeneration === startGeneration && executableCache.get(cacheKey2) === cached2) {
              executableCache.delete(cacheKey2);
            }
          }
        }
        const result = await probeWindowsPathAsync(program, pathValue, env, isFile, probeTimeoutMs);
        if (useCache && !result.timedOut && cacheGeneration === startGeneration) {
          storeExecutableCache(cacheKey2, result.resolved, now);
        }
        return result;
      };
      const promise = run();
      if (useCache) {
        inFlightAsync.set(cacheKey2, promise);
        const cleanup = () => {
          if (inFlightAsync.get(cacheKey2) === promise) {
            inFlightAsync.delete(cacheKey2);
          }
        };
        void promise.then(cleanup, cleanup);
      }
      return promise;
    }
    async function resolveWindowsPathExecutableIfPresentAsync(...args) {
      return (await resolveWindowsPathExecutableDetailedAsync(...args)).resolved;
    }
    async function resolveWindowsPathExecutableAsync3(...args) {
      return await resolveWindowsPathExecutableIfPresentAsync(...args) ?? (0, windows_system_binary_1.windowsSystem32Binary)(args[0], args[1]);
    }
  }
});

// src/packages/process-host/dist/wsl-distro-allowlist.js
var require_wsl_distro_allowlist = __commonJS({
  "src/packages/process-host/dist/wsl-distro-allowlist.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.WSL_DISTRO_NOT_ALLOWLISTED_CODE = exports2.WSL_DISTRO_ALLOWLIST_ENV = void 0;
    exports2.parseWslDistroAllowlist = parseWslDistroAllowlist;
    exports2.assertWslDistroAllowed = assertWslDistroAllowed3;
    exports2.WSL_DISTRO_ALLOWLIST_ENV = "ORCA_INTERNAL_WSL_DISTRO_ALLOWLIST";
    exports2.WSL_DISTRO_NOT_ALLOWLISTED_CODE = "ORCA_WSL_DISTRO_NOT_ALLOWLISTED";
    var EXEMPT_FLAGS = /* @__PURE__ */ new Set([
      "-l",
      "--list",
      "-v",
      "--verbose",
      "-q",
      "--quiet",
      "--running",
      "--all",
      "-o",
      "--online",
      "--status",
      "--version",
      "--help"
    ]);
    var DISTRO_FLAGS = /* @__PURE__ */ new Set([
      "-d",
      "--distribution",
      "--distribution-id",
      "-t",
      "--terminate",
      "--unregister"
    ]);
    var VALUE_FLAGS = /* @__PURE__ */ new Set(["-u", "--user", "--cd", "--shell-type"]);
    var COMMAND_START = /* @__PURE__ */ new Set(["--exec", "-e", "--"]);
    var DISTRO_NAME = /^[A-Za-z0-9._-]+$/;
    var parsedFor;
    var parsedAllowlist = null;
    var warnedMalformed = false;
    function parseWslDistroAllowlist(value) {
      const names = value.split(",").map((name) => name.trim());
      if (names.some((name) => !DISTRO_NAME.test(name))) {
        return null;
      }
      return new Set(names.map((name) => name.toLowerCase()));
    }
    function isWslProgram(program) {
      const base = program.slice(Math.max(program.lastIndexOf("/"), program.lastIndexOf("\\")) + 1);
      const lower = base.toLowerCase();
      return lower === "wsl" || lower === "wsl.exe";
    }
    function refusalReason(args, allowlist) {
      const targets = [];
      let exemptOnly = true;
      for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        if (COMMAND_START.has(arg) || !arg.startsWith("-")) {
          exemptOnly = false;
          break;
        }
        if (DISTRO_FLAGS.has(arg)) {
          exemptOnly = false;
          const name = args[index + 1];
          targets.push(arg === "--distribution-id" ? "" : name ?? "");
          index++;
          continue;
        }
        if (arg === "--shutdown") {
          return "wsl --shutdown stops every distro";
        }
        if (VALUE_FLAGS.has(arg)) {
          index++;
        }
        if (!EXEMPT_FLAGS.has(arg)) {
          exemptOnly = false;
        }
      }
      if (exemptOnly) {
        return null;
      }
      if (allowlist === null) {
        return `${exports2.WSL_DISTRO_ALLOWLIST_ENV} is malformed, so no distro is allowed`;
      }
      if (targets.length === 0) {
        return "the call does not name a distro";
      }
      const refused = targets.find((name) => !allowlist.has(name.toLowerCase()));
      return refused === void 0 ? null : `distro "${refused}" is not on the allowlist`;
    }
    function readAllowlist(value) {
      if (parsedFor !== value) {
        parsedFor = value;
        parsedAllowlist = parseWslDistroAllowlist(value);
        if (parsedAllowlist === null && !warnedMalformed) {
          warnedMalformed = true;
          console.warn(`[process-host] ${exports2.WSL_DISTRO_ALLOWLIST_ENV} is malformed; refusing every WSL distro exec`);
        }
      }
      return parsedAllowlist;
    }
    function assertWslDistroAllowed3(program, args) {
      const value = process.env[exports2.WSL_DISTRO_ALLOWLIST_ENV];
      if (value === void 0) {
        return;
      }
      if (!isWslProgram(program)) {
        return;
      }
      const argv = typeof args === "string" ? args.split(/\s+/).filter(Boolean) : args;
      const reason = refusalReason(argv, readAllowlist(value));
      if (reason !== null) {
        throw Object.assign(new Error(`WSL exec refused: ${reason}`), {
          code: exports2.WSL_DISTRO_NOT_ALLOWLISTED_CODE
        });
      }
    }
  }
});

// src/packages/process-host/dist/wsl-not-installed-latch.js
var require_wsl_not_installed_latch = __commonJS({
  "src/packages/process-host/dist/wsl-not-installed-latch.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.latchWslNotInstalled = latchWslNotInstalled2;
    exports2.assertWslNotLatchedAbsent = assertWslNotLatchedAbsent2;
    var WSL_NOT_INSTALLED_CODE = "ENOENT";
    var wslNotInstalled = false;
    function isWslProgram(program) {
      const base = program.slice(Math.max(program.lastIndexOf("/"), program.lastIndexOf("\\")) + 1);
      const lower = base.toLowerCase();
      return lower === "wsl" || lower === "wsl.exe";
    }
    function latchWslNotInstalled2() {
      wslNotInstalled = true;
    }
    function assertWslNotLatchedAbsent2(program) {
      if (wslNotInstalled && isWslProgram(program)) {
        throw Object.assign(new Error("wsl.exe not spawned: WSL is not installed"), {
          code: WSL_NOT_INSTALLED_CODE
        });
      }
    }
  }
});

// src/packages/process-host/dist/spawn-resolution.js
var require_spawn_resolution = __commonJS({
  "src/packages/process-host/dist/spawn-resolution.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.resolveSpawn = resolveSpawn;
    exports2.resolveSpawnExecutableAsync = resolveSpawnExecutableAsync;
    var windows_command_line_1 = require_windows_command_line();
    var windows_cmd_shim_resolution_1 = require_windows_cmd_shim_resolution();
    var native_executable_resolution_1 = require_native_executable_resolution();
    var windows_path_executable_1 = require_windows_path_executable();
    var windows_system_binary_1 = require_windows_system_binary();
    var wsl_distro_allowlist_1 = require_wsl_distro_allowlist();
    var wsl_not_installed_latch_1 = require_wsl_not_installed_latch();
    function resolveSpawn(spec, platform) {
      const args = spec.args ?? [];
      (0, wsl_not_installed_latch_1.assertWslNotLatchedAbsent)(spec.program);
      (0, wsl_distro_allowlist_1.assertWslDistroAllowed)(spec.program, args);
      const base = {
        cwd: spec.cwd,
        env: spec.env,
        stdio: spec.stdio ?? ["pipe", "pipe", "pipe"],
        serialization: spec.serialization,
        // GUI-subsystem parents otherwise spawn visible consoles that steal foreground input.
        windowsHide: true,
        detached: spec.detached,
        windowsVerbatimArguments: spec.windowsVerbatimArguments,
        // shell:true loses argument escaping and disables windowsHide.
        shell: false,
        ...spec.terminationBarrier && platform !== "win32" ? { detached: true } : {}
      };
      const program = (0, windows_path_executable_1.resolveWindowsPathExecutable)(spec.program, spec.env ?? process.env, platform);
      if (platform !== "win32" || !(0, windows_command_line_1.isCmdInterpretedProgram)(program)) {
        return { file: program, args, options: base };
      }
      const shim = (0, windows_cmd_shim_resolution_1.resolveWindowsCmdShim)(program, spec.env ?? process.env);
      if (shim) {
        return {
          file: shim.program,
          args: [...shim.prefixArgs, ...args],
          options: {
            ...base,
            ...shim.env ? { env: shim.env } : {},
            // Node must quote argv normally after replacing the caller-owned cmd line.
            windowsVerbatimArguments: void 0
          }
        };
      }
      const comSpec = (0, windows_system_binary_1.windowsComSpec)(spec.env ?? process.env, process.env);
      return {
        file: comSpec,
        args: [(0, windows_command_line_1.buildWindowsCmdShimCommandLine)(program, args)],
        options: { ...base, windowsVerbatimArguments: true }
      };
    }
    function resolveSpawnExecutableAsync(program, env) {
      if (process.platform === "win32" && (0, windows_path_executable_1.isBareWindowsExecutable)(program)) {
        return (0, windows_path_executable_1.resolveWindowsPathExecutableAsync)(program, env ?? process.env).then((resolved3) => ({ program: resolved3 }), () => ({}));
      }
      if (process.platform === "darwin") {
        return native_executable_resolution_1.nativeExecutableResolver.resolveAsync(program, env).then((selection) => ({ selection }), () => ({}));
      }
      return null;
    }
  }
});

// src/packages/process-host/dist/spawn-observer.js
var require_spawn_observer = __commonJS({
  "src/packages/process-host/dist/spawn-observer.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.E2E_USER_DATA_DIR_ENV = exports2.E2E_SPAWN_LOG_ENV = exports2.syncSpawnBoundary = void 0;
    exports2.setSyncSpawnBoundary = setSyncSpawnBoundary;
    exports2.setSpawnObserver = setSpawnObserver;
    exports2.notifySpawnObserver = notifySpawnObserver;
    exports2.hasSpawnObserver = hasSpawnObserver;
    var node_fs_1 = require("node:fs");
    function setSyncSpawnBoundary(boundary) {
      exports2.syncSpawnBoundary = boundary;
    }
    var observer2 = null;
    exports2.E2E_SPAWN_LOG_ENV = "ORCA_E2E_SPAWN_LOG";
    exports2.E2E_USER_DATA_DIR_ENV = "ORCA_E2E_USER_DATA_DIR";
    function e2eSpawnLog() {
      return process.env[exports2.E2E_USER_DATA_DIR_ENV] && process.env[exports2.E2E_SPAWN_LOG_ENV] || void 0;
    }
    function setSpawnObserver(next) {
      observer2 = next;
    }
    function notifySpawnObserver(command, args, blockMs) {
      observer2?.(command, args, blockMs);
      const log = e2eSpawnLog();
      if (log) {
        try {
          const limit = Error.stackTraceLimit;
          Error.stackTraceLimit = 60;
          const raw = new Error("spawn-log caller").stack ?? "";
          Error.stackTraceLimit = limit;
          const stack = raw.split("\n").slice(2).map((line) => line.trim()).filter((line) => !/\((node:|<anonymous>)|^at (new Promise|process\.)/.test(line)).slice(0, 30);
          (0, node_fs_1.appendFileSync)(log, `${JSON.stringify({ file: command, args, at: Date.now(), stack })}
`);
        } catch {
        }
      }
    }
    function hasSpawnObserver() {
      return observer2 !== null || e2eSpawnLog() !== void 0;
    }
  }
});

// src/packages/process-host/dist/native-process-spawn.js
var require_native_process_spawn = __commonJS({
  "src/packages/process-host/dist/native-process-spawn.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.dropInheritedNiceBoost = dropInheritedNiceBoost;
    exports2.spawnNativeProcess = spawnNativeProcess3;
    exports2.spawnNativeProcessSync = spawnNativeProcessSync;
    exports2.execNativeFileSync = execNativeFileSync;
    var node_child_process_1 = require("node:child_process");
    var node_os_1 = require("node:os");
    var native_executable_resolution_1 = require_native_executable_resolution();
    var windows_path_executable_1 = require_windows_path_executable();
    var spawn_observer_1 = require_spawn_observer();
    function eligible(options) {
      const stdio = options.stdio;
      return !options.shell && options.uid === void 0 && options.gid === void 0 && (stdio === void 0 || typeof stdio === "string" || stdio.every((value) => value == null || typeof value === "number" || value === "pipe" || value === "ignore" || value === "inherit" || value === "overlapped"));
    }
    function spawnFailure(error) {
      return error instanceof Error && "syscall" in error && typeof error.syscall === "string" && /^spawn(?:Sync)?(?: |$)/.test(error.syscall);
    }
    var CHROMIUM_UI_THREAD_NICE = -8;
    function dropInheritedNiceBoost(pid) {
      if (process.platform !== "linux" || !pid) {
        return;
      }
      try {
        if ((0, node_os_1.getPriority)(pid) === CHROMIUM_UI_THREAD_NICE) {
          (0, node_os_1.setPriority)(pid, node_os_1.constants.priority.PRIORITY_NORMAL);
        }
      } catch {
      }
    }
    function spawnNativeProcess3(program, args, options, selection, observe) {
      let startedAt = performance.now();
      const safeProgram = options.shell ? program : (0, windows_path_executable_1.resolveWindowsPathExecutable)(program, options.env);
      const selected = eligible(options) && options.timeout === void 0 && options.signal === void 0 ? selection ?? native_executable_resolution_1.nativeExecutableResolver.resolve(safeProgram, options.env) : { program: safeProgram, file: safeProgram };
      const file = native_executable_resolution_1.nativeExecutableResolver.file(selected, options.env);
      const launch = (binary) => {
        const boundary = spawn_observer_1.syncSpawnBoundary;
        const start = boundary?.enter("child_process.spawn", options.shell ? "<shell>" : binary);
        try {
          const child2 = (0, node_child_process_1.spawn)(binary, [...args], {
            ...options,
            ...binary !== safeProgram ? { argv0: options.argv0 || safeProgram } : {}
          });
          dropInheritedNiceBoost(child2.pid);
          return child2;
        } finally {
          if (start !== void 0) {
            boundary?.exit(start, "child_process.spawn", options.shell ? "<shell>" : binary);
          }
          observe?.(binary, args, performance.now() - startedAt);
          startedAt = performance.now();
        }
      };
      let child;
      try {
        child = launch(file);
      } catch (error) {
        if (file === safeProgram || !spawnFailure(error)) {
          throw error;
        }
        const fallback2 = launch(safeProgram);
        if (fallback2.pid && fallback2.pid > 0) {
          native_executable_resolution_1.nativeExecutableResolver.nativeFallbackStarted(selected);
        }
        return fallback2;
      }
      if (file === safeProgram || child.pid && child.pid > 0) {
        return child;
      }
      child.on("error", () => {
      });
      const fallback = launch(safeProgram);
      if (fallback.pid && fallback.pid > 0) {
        native_executable_resolution_1.nativeExecutableResolver.nativeFallbackStarted(selected);
      }
      return fallback;
    }
    function noChildSyncFailure(result) {
      if (result === null || typeof result !== "object") {
        return false;
      }
      const value = result;
      return value.pid === 0 && value.status === null && value.signal === null && spawnFailure(value.error ?? result);
    }
    function logicalError(error, file, program) {
      if (!(error instanceof Error) || file === program) {
        return;
      }
      for (const prefix of ["Command failed: ", "spawnSync ", "spawn "]) {
        if (error.message.startsWith(`${prefix}${file}`)) {
          error.message = `${prefix}${program}${error.message.slice(prefix.length + file.length)}`;
          break;
        }
      }
    }
    function runNativeSync(source, program, args, options, run, started, observe) {
      let startedAt = performance.now();
      const safeProgram = options.shell ? program : (0, windows_path_executable_1.resolveWindowsPathExecutable)(program, options.env);
      const deadline = options.timeout && options.timeout > 0 ? startedAt + options.timeout : null;
      const selected = eligible(options) ? native_executable_resolution_1.nativeExecutableResolver.resolve(safeProgram, options.env) : { program: safeProgram, file: safeProgram };
      const file = native_executable_resolution_1.nativeExecutableResolver.file(selected, options.env);
      const launch = (binary) => {
        const boundary = spawn_observer_1.syncSpawnBoundary;
        const start = boundary?.enter(source, options.shell ? "<shell>" : binary);
        try {
          return run(binary, {
            ...options,
            ...binary !== safeProgram ? { argv0: options.argv0 || safeProgram } : {},
            ...deadline ? { timeout: Math.max(1, Math.ceil(deadline - performance.now())) } : {}
          });
        } catch (error) {
          logicalError(error, binary, program);
          throw error;
        } finally {
          if (start !== void 0) {
            boundary?.exit(start, source, options.shell ? "<shell>" : binary);
          }
          observe?.(binary, args, performance.now() - startedAt);
          startedAt = performance.now();
        }
      };
      let result;
      try {
        result = launch(file);
      } catch (error) {
        if (file === safeProgram || !noChildSyncFailure(error) || deadline && performance.now() >= deadline) {
          throw error;
        }
        try {
          const fallback = launch(safeProgram);
          if (started(fallback)) {
            native_executable_resolution_1.nativeExecutableResolver.nativeFallbackStarted(selected);
          }
          return fallback;
        } catch (fallbackError) {
          if (fallbackError && typeof fallbackError === "object" && "pid" in fallbackError && typeof fallbackError.pid === "number" && fallbackError.pid > 0) {
            native_executable_resolution_1.nativeExecutableResolver.nativeFallbackStarted(selected);
          }
          throw fallbackError;
        }
      }
      if (file !== safeProgram && noChildSyncFailure(result) && (!deadline || performance.now() < deadline)) {
        result = launch(safeProgram);
        if (started(result)) {
          native_executable_resolution_1.nativeExecutableResolver.nativeFallbackStarted(selected);
        }
      }
      if (result && typeof result === "object" && "error" in result) {
        logicalError(result.error, file, program);
      }
      return result;
    }
    function spawnNativeProcessSync(program, args, options, observe) {
      return runNativeSync("child_process.spawnSync", program, args, options, (file, opts) => (0, node_child_process_1.spawnSync)(file, [...args], { ...opts, encoding: null }), (result) => result.pid > 0, observe);
    }
    function execNativeFileSync(program, args, options, observe) {
      return runNativeSync("child_process.execFileSync", program, args, options, (file, opts) => (0, node_child_process_1.execFileSync)(file, [...args], opts), () => true, observe);
    }
  }
});

// src/packages/process-host/dist/process-spec.js
var require_process_spec = __commonJS({
  "src/packages/process-host/dist/process-spec.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.DEFAULT_MAX_OUTPUT_BYTES = exports2.DEFAULT_PROCESS_TIMEOUT_MS = void 0;
    exports2.DEFAULT_PROCESS_TIMEOUT_MS = 3e4;
    exports2.DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
  }
});

// src/packages/process-host/dist/spawn-process.js
var require_spawn_process = __commonJS({
  "src/packages/process-host/dist/spawn-process.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.spawnProcess = spawnProcess;
    exports2.setDefaultProcessLauncher = setDefaultProcessLauncher;
    exports2.launchWithDefaultProcessLauncher = launchWithDefaultProcessLauncher;
    exports2.launchOrSpawnProcess = launchOrSpawnProcess;
    exports2.terminateChild = terminateChild;
    var spawn_resolution_1 = require_spawn_resolution();
    var spawn_observer_1 = require_spawn_observer();
    var native_process_spawn_1 = require_native_process_spawn();
    var windows_path_executable_1 = require_windows_path_executable();
    var process_spec_1 = require_process_spec();
    var wsl_distro_allowlist_1 = require_wsl_distro_allowlist();
    var wsl_not_installed_latch_1 = require_wsl_not_installed_latch();
    function spawnProcess(spec, selection) {
      const resolved3 = (0, spawn_resolution_1.resolveSpawn)(spec, process.platform);
      return (0, native_process_spawn_1.spawnNativeProcess)(resolved3.file, resolved3.args, resolved3.options, selection?.program === resolved3.file ? selection : void 0, (0, spawn_observer_1.hasSpawnObserver)() ? spawn_observer_1.notifySpawnObserver : void 0);
    }
    var defaultLauncher = null;
    function setDefaultProcessLauncher(next) {
      defaultLauncher = next;
    }
    function launchWithDefaultProcessLauncher(spec, outputCapture = "head") {
      return spec.launch ? spec.launch(spec, outputCapture) : defaultLauncher?.(spec, outputCapture) ?? null;
    }
    var directSpawnSpecs = /* @__PURE__ */ new WeakSet();
    function awaitPendingWindowsSpec(spec, pending4, reportTerminated, runDirect) {
      const budgetMs = spec.timeoutMs === null ? null : spec.timeoutMs ?? process_spec_1.DEFAULT_PROCESS_TIMEOUT_MS;
      const deadline = budgetMs === null ? null : Date.now() + budgetMs;
      return new Promise((resolve8, reject) => {
        let settled = false;
        let timer;
        const done = (act) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          spec.signal?.removeEventListener("abort", onAbort);
          act();
        };
        const finishEarly = (timedOut) => done(() => {
          reportTerminated();
          resolve8({ code: null, signal: null, stdout: "", stderr: "", timedOut });
        });
        const onAbort = () => finishEarly(false);
        spec.signal?.addEventListener("abort", onAbort, { once: true });
        if (spec.signal?.aborted) {
          return onAbort();
        }
        if (budgetMs !== null) {
          timer = setTimeout(() => finishEarly(true), budgetMs);
          timer.unref?.();
        }
        pending4.then((next) => {
          const remaining = deadline === null ? null : deadline - Date.now();
          if (remaining !== null && remaining <= 0) {
            return finishEarly(true);
          }
          done(() => {
            const directSpec = { ...next, timeoutMs: remaining };
            directSpawnSpecs.add(directSpec);
            resolve8(runDirect(directSpec));
          });
        }, (error) => done(() => {
          reportTerminated();
          reject(error);
        }));
      });
    }
    function launchOrSpawnProcess(spec, outputCapture = "head") {
      if (directSpawnSpecs.delete(spec)) {
        return { launched: null, child: spawnProcess(spec) };
      }
      const launched = launchWithDefaultProcessLauncher(spec, outputCapture);
      if (!launched && process.platform === "win32" && (0, windows_path_executable_1.isBareWindowsExecutable)(spec.program)) {
        (0, wsl_not_installed_latch_1.assertWslNotLatchedAbsent)(spec.program);
        (0, wsl_distro_allowlist_1.assertWslDistroAllowed)(spec.program, spec.args ?? []);
        const lookup = (0, windows_path_executable_1.resolveWindowsPathExecutableAsync)(spec.program, spec.env ?? process.env).then((program) => ({ ...spec, program }));
        return {
          launched: null,
          pending: (reportTerminated, runDirect) => awaitPendingWindowsSpec(spec, lookup, reportTerminated, runDirect)
        };
      }
      return { launched, child: launched?.child ?? spawnProcess(spec) };
    }
    function terminateChild(child, signal) {
      try {
        child.kill(signal);
      } catch {
      }
    }
  }
});

// src/packages/process-host/dist/process-tree-kill-gate.js
var require_process_tree_kill_gate = __commonJS({
  "src/packages/process-host/dist/process-tree-kill-gate.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.setProcessTreeKillGate = setProcessTreeKillGate2;
    exports2.admitProcessTreeKill = admitProcessTreeKill;
    var gate = null;
    function setProcessTreeKillGate2(next) {
      gate = next;
    }
    function admitProcessTreeKill(kill) {
      try {
        return gate?.(kill) ?? true;
      } catch {
        return true;
      }
    }
  }
});

// src/packages/process-host/dist/windows-tree-kill.js
var require_windows_tree_kill = __commonJS({
  "src/packages/process-host/dist/windows-tree-kill.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2._setWindowsTaskkillLauncherForTests = exports2.launchSystemTaskkill = exports2.WINDOWS_TASKKILL_AFTER_ROOT_EXIT_MS = exports2.WINDOWS_TASKKILL_DEADLINE_MS = exports2.WINDOWS_TASKKILL_WAIT_MS = void 0;
    exports2.trackedWindowsTreeKill = trackedWindowsTreeKill;
    exports2.windowsTreeKillFor = windowsTreeKillFor2;
    exports2.inFlightWindowsTreeKill = inFlightWindowsTreeKill;
    exports2.startWindowsTreeKill = startWindowsTreeKill;
    exports2.waitForWindowsTreeKill = waitForWindowsTreeKill;
    exports2.setDefaultWindowsTaskkillLauncher = setDefaultWindowsTaskkillLauncher;
    var node_child_process_1 = require("node:child_process");
    var node_os_1 = require("node:os");
    var windows_system_binary_1 = require_windows_system_binary();
    exports2.WINDOWS_TASKKILL_WAIT_MS = 5e3;
    exports2.WINDOWS_TASKKILL_DEADLINE_MS = 3e4;
    exports2.WINDOWS_TASKKILL_AFTER_ROOT_EXIT_MS = 2e3;
    var launchSystemTaskkill = (rootPid) => (0, node_child_process_1.spawn)((0, windows_system_binary_1.windowsSystem32Binary)("taskkill.exe"), ["/pid", String(rootPid), "/t", "/f"], {
      stdio: "ignore",
      windowsHide: true,
      shell: false
    });
    exports2.launchSystemTaskkill = launchSystemTaskkill;
    var launchTaskkill = exports2.launchSystemTaskkill;
    var treeKills = /* @__PURE__ */ new WeakMap();
    function trackedWindowsTreeKill(child) {
      const kill = treeKills.get(child);
      return kill && kill.verdict() !== "unverifiable" ? kill : void 0;
    }
    function windowsTreeKillFor2(child) {
      return treeKills.get(child);
    }
    function inFlightWindowsTreeKill(child) {
      const kill = treeKills.get(child);
      return kill?.verdict() === "live" ? kill.settled : void 0;
    }
    function startWindowsTreeKill(child, rootPid, killRoot) {
      const existing = trackedWindowsTreeKill(child);
      if (existing) {
        return existing;
      }
      let verdict = "live";
      let resolveSettled = () => {
      };
      const settled = new Promise((resolve8) => {
        resolveSettled = resolve8;
      });
      const kill = { verdict: () => verdict, settled };
      treeKills.set(child, kill);
      let killer;
      let deadline;
      let afterRootExit;
      const abandon = () => {
        try {
          killer?.kill();
        } catch {
        }
        finish("unverifiable");
      };
      const onRootExit = () => {
        killer?.cancelPendingSpawn?.();
        afterRootExit ??= setTimeout(abandon, exports2.WINDOWS_TASKKILL_AFTER_ROOT_EXIT_MS);
        afterRootExit.unref?.();
      };
      function finish(next) {
        if (verdict !== "live") {
          return;
        }
        verdict = next;
        clearTimeout(deadline);
        clearTimeout(afterRootExit);
        child.off("exit", onRootExit);
        if (next === "unverifiable") {
          if (killer?.fallback) {
            killer.fallback();
          } else {
            killRoot();
          }
        }
        resolveSettled(next);
      }
      try {
        killer = launchTaskkill(rootPid, child);
      } catch {
        finish("unverifiable");
        return kill;
      }
      const prioritize = () => {
        if (process.platform !== "win32" || killer?.pid === void 0) {
          return;
        }
        try {
          if ((0, node_os_1.getPriority)(killer.pid) > node_os_1.constants.priority.PRIORITY_NORMAL) {
            (0, node_os_1.setPriority)(killer.pid, node_os_1.constants.priority.PRIORITY_NORMAL);
          }
        } catch {
        }
      };
      const watch = (walk) => {
        killer = walk;
        if (walk.pid === void 0) {
          walk.once("spawn", prioritize);
        } else {
          prioritize();
        }
        const onClose = (code) => finish(code === 0 ? "exited" : "unverifiable");
        walk.once("close", onClose);
        walk.once("error", (error) => {
          walk.off("close", onClose);
          if (verdict !== "live" || !walk.recover) {
            finish("unverifiable");
            return;
          }
          void walk.recover(error).then((retry) => {
            const replacement = verdict === "live" ? retry?.() : void 0;
            if (replacement) {
              watch(replacement);
            } else {
              finish("unverifiable");
            }
          }).catch(() => finish("unverifiable"));
        });
      };
      watch(killer);
      deadline = setTimeout(abandon, exports2.WINDOWS_TASKKILL_DEADLINE_MS);
      deadline.unref?.();
      child.once("exit", onRootExit);
      if (childProcessExited(child)) {
        onRootExit();
      }
      return kill;
    }
    function waitForWindowsTreeKill(kill, waitMs = exports2.WINDOWS_TASKKILL_WAIT_MS) {
      if (kill.verdict() !== "live") {
        return Promise.resolve(kill.verdict() === "exited");
      }
      return new Promise((resolve8) => {
        const timer = setTimeout(() => resolve8(false), waitMs);
        timer.unref?.();
        void kill.settled.then((verdict) => {
          clearTimeout(timer);
          resolve8(verdict === "exited");
        });
      });
    }
    function childProcessExited(child) {
      return (child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null;
    }
    function setDefaultWindowsTaskkillLauncher(launcher) {
      launchTaskkill = launcher ?? exports2.launchSystemTaskkill;
    }
    exports2._setWindowsTaskkillLauncherForTests = setDefaultWindowsTaskkillLauncher;
  }
});

// src/packages/process-host/dist/process-tree-termination.js
var require_process_tree_termination = __commonJS({
  "src/packages/process-host/dist/process-tree-termination.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.setPosixProcessTableReader = setPosixProcessTableReader;
    exports2.signalProcessTree = signalProcessTree;
    exports2.forceTerminateProcessTree = forceTerminateProcessTree3;
    exports2.childProcessHasExited = childProcessHasExited;
    exports2.posixProcessGroupQuiet = posixProcessGroupQuiet2;
    exports2.processGroupExists = processGroupExists;
    var node_child_process_1 = require("node:child_process");
    var process_tree_kill_gate_1 = require_process_tree_kill_gate();
    var windows_tree_kill_1 = require_windows_tree_kill();
    var PROBE_INTERVAL_MS = 25;
    var SUBPROCESS_TIMEOUT_MS = 2e3;
    var MAX_PS_OUTPUT_BYTES = 8 * 1024 * 1024;
    var GROUP_PS_ARGS = ["-axo", "pgid=,state="];
    var processTableReader = null;
    function setPosixProcessTableReader(reader) {
      processTableReader = reader;
    }
    function signalProcessTree(child, signal) {
      if (!child.pid) {
        killRoot(child, signal);
        return Promise.resolve(true);
      }
      if (process.platform === "win32") {
        const tracked = (0, windows_tree_kill_1.trackedWindowsTreeKill)(child);
        if (tracked) {
          return (0, windows_tree_kill_1.waitForWindowsTreeKill)(tracked);
        }
        if (childProcessHasExited(child)) {
          killRoot(child, signal);
          return Promise.resolve(false);
        }
        return taskkillTree(child, child.pid, signal);
      }
      if (!(0, process_tree_kill_gate_1.admitProcessTreeKill)({
        pid: child.pid,
        site: "run-process-tree",
        scope: "posix-process-group"
      })) {
        killRoot(child, signal);
        return Promise.resolve(false);
      }
      try {
        process.kill(-child.pid, signal);
        return Promise.resolve(true);
      } catch {
        return Promise.resolve(!processGroupExists(child.pid));
      }
    }
    async function forceTerminateProcessTree3(child) {
      const signaled = await signalProcessTree(child, "SIGKILL");
      if (!signaled) {
        return false;
      }
      if (process.platform !== "win32" && child.pid) {
        return waitForPosixProcessGroupQuiescence(child.pid);
      }
      return true;
    }
    function childProcessHasExited(child) {
      return (child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null;
    }
    function taskkillTree(child, rootPid, signal) {
      if (!(0, process_tree_kill_gate_1.admitProcessTreeKill)({ pid: rootPid, site: "run-process-tree", scope: "win-taskkill-tree" })) {
        killRoot(child, signal);
        return Promise.resolve(false);
      }
      return (0, windows_tree_kill_1.waitForWindowsTreeKill)((0, windows_tree_kill_1.startWindowsTreeKill)(child, rootPid, () => killRoot(child, signal)));
    }
    async function posixProcessGroupQuiet2(processGroupId) {
      if (!processGroupExists(processGroupId)) {
        return true;
      }
      const states2 = await readPosixProcessGroupStates(processGroupId);
      return states2 !== null && states2.every((state) => state.startsWith("Z"));
    }
    async function waitForPosixProcessGroupQuiescence(processGroupId) {
      const deadline = Date.now() + SUBPROCESS_TIMEOUT_MS;
      while (true) {
        if (!processGroupExists(processGroupId)) {
          return true;
        }
        const states2 = await readPosixProcessGroupStates(processGroupId);
        if (states2 ? states2.every((state) => state.startsWith("Z")) : !processGroupExists(processGroupId)) {
          return true;
        }
        if (Date.now() >= deadline) {
          return false;
        }
        await new Promise((resolve8) => setTimeout(resolve8, PROBE_INTERVAL_MS));
      }
    }
    var runningTableRead;
    var queuedTableRead;
    function indexGroupStates(output) {
      if (output === null) {
        return null;
      }
      const groups = /* @__PURE__ */ new Map();
      for (const line of output.split("\n")) {
        const row = line.trim();
        if (!row) {
          continue;
        }
        const match = row.match(/^(\d+)\s+(\S+)$/);
        if (!match) {
          return null;
        }
        const id = Number(match[1]);
        const states2 = groups.get(id);
        if (states2) {
          states2.push(match[2]);
        } else {
          groups.set(id, [match[2]]);
        }
      }
      return groups.size ? groups : null;
    }
    function startTableRead() {
      runningTableRead = readPosixProcessTable().then(indexGroupStates).finally(() => {
        runningTableRead = void 0;
      });
      return runningTableRead;
    }
    function readTableAfterNow() {
      if (!runningTableRead) {
        return startTableRead();
      }
      queuedTableRead ??= runningTableRead.then(() => {
        queuedTableRead = void 0;
        return startTableRead();
      });
      return queuedTableRead;
    }
    function readPosixProcessGroupStates(processGroupId) {
      return readTableAfterNow().then((groups) => groups ? groups.get(processGroupId) ?? [] : null);
    }
    async function readPosixProcessTable() {
      if (processTableReader) {
        try {
          return await processTableReader(GROUP_PS_ARGS, SUBPROCESS_TIMEOUT_MS, MAX_PS_OUTPUT_BYTES);
        } catch {
          return null;
        }
      }
      return new Promise((resolve8) => {
        let probe;
        try {
          probe = (0, node_child_process_1.spawn)("ps", GROUP_PS_ARGS, {
            stdio: ["ignore", "pipe", "ignore"],
            windowsHide: true,
            shell: false
          });
        } catch {
          resolve8(null);
          return;
        }
        let output = "";
        let truncated = false;
        let settled = false;
        const finish = (table) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          resolve8(table);
        };
        probe.stdout?.on("data", (chunk) => {
          const text = chunk.toString();
          if (output.length + text.length > MAX_PS_OUTPUT_BYTES) {
            truncated = true;
            return;
          }
          output += text;
        });
        probe.stdout?.on("error", () => {
        });
        probe.once("error", () => finish(null));
        probe.once("close", (code) => {
          if (code !== 0 || truncated) {
            finish(null);
            return;
          }
          finish(output);
        });
        const timer = setTimeout(() => {
          probe.kill();
          finish(null);
        }, SUBPROCESS_TIMEOUT_MS);
        timer.unref?.();
      });
    }
    function processGroupExists(processGroupId) {
      try {
        process.kill(-processGroupId, 0);
        return true;
      } catch (error) {
        return !(typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH");
      }
    }
    function killRoot(child, signal) {
      try {
        child.kill(signal);
      } catch {
      }
    }
  }
});

// src/packages/process-host/dist/posix-group-termination.js
var require_posix_group_termination = __commonJS({
  "src/packages/process-host/dist/posix-group-termination.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.PROCESS_EXIT_GRACE_MS = void 0;
    exports2.createPosixGroupTermination = createPosixGroupTermination3;
    var promises_1 = require("node:timers/promises");
    var process_tree_termination_1 = require_process_tree_termination();
    exports2.PROCESS_EXIT_GRACE_MS = 2e3;
    function createPosixGroupTermination3(child, onTerminated, waitForGroup = false) {
      let stopping = false;
      let reported = false;
      let attempt;
      let grace;
      let resolveAttempt;
      const report = () => {
        if (reported) {
          return;
        }
        reported = true;
        clearTimeout(grace);
        onTerminated();
        resolveAttempt?.(true);
      };
      const absent = () => !child.pid || !(0, process_tree_termination_1.processGroupExists)(child.pid);
      return {
        stop() {
          if (attempt) {
            return attempt;
          }
          stopping = true;
          attempt = new Promise((resolve8) => {
            resolveAttempt = resolve8;
          });
          if (reported || absent()) {
            report();
            resolveAttempt?.(true);
            return attempt;
          }
          void (0, process_tree_termination_1.signalProcessTree)(child).catch(() => false);
          if (absent()) {
            report();
            return attempt;
          }
          grace = setTimeout(() => {
            void (0, process_tree_termination_1.forceTerminateProcessTree)(child).catch(() => false).then(async (verified) => {
              if (verified) {
                report();
              } else {
                try {
                  child.kill("SIGKILL");
                } catch {
                }
                if (waitForGroup && child.pid) {
                  while (!reported && !await (0, process_tree_termination_1.posixProcessGroupQuiet)(child.pid)) {
                    await (0, promises_1.setTimeout)(1e3);
                  }
                  report();
                }
              }
              resolveAttempt?.(verified);
            });
          }, exports2.PROCESS_EXIT_GRACE_MS);
          if (!waitForGroup) {
            grace.unref?.();
          }
          return attempt;
        },
        close() {
          if (!stopping || absent()) {
            report();
          }
        }
      };
    }
  }
});

// src/packages/process-host/dist/growing-byte-buffer.js
var require_growing_byte_buffer = __commonJS({
  "src/packages/process-host/dist/growing-byte-buffer.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.GrowingByteBuffer = void 0;
    var GrowingByteBuffer = class {
      storage = Buffer.alloc(0);
      // Live bytes are storage[start, start + length); the head offset keeps prefix discards O(1).
      start = 0;
      length = 0;
      get byteLength() {
        return this.length;
      }
      append(bytes) {
        if (bytes.byteLength === 0) {
          return;
        }
        const required = this.length + bytes.byteLength;
        if (this.start + required > this.storage.byteLength) {
          this.reclaimHeadRoom(required);
        }
        const source = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        source.copy(this.storage, this.start + this.length);
        this.length = required;
      }
      appendRetainedSuffix(bytes, maxBytes) {
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
          throw new RangeError("Retained suffix limit must be a non-negative safe integer");
        }
        if (maxBytes === 0) {
          this.clear();
          return;
        }
        const source = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (source.byteLength >= maxBytes) {
          this.storage = Buffer.from(source.subarray(source.byteLength - maxBytes));
          this.start = 0;
          this.length = maxBytes;
          return;
        }
        this.retainSuffix(maxBytes - source.byteLength);
        this.append(source);
      }
      indexOfByte(value, byteOffset = 0) {
        return this.storage.subarray(this.start, this.start + this.length).indexOf(value, byteOffset);
      }
      takePrefixString(byteLength, encoding = "utf8") {
        if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > this.length) {
          throw new RangeError("Prefix length exceeds retained bytes");
        }
        const value = this.storage.toString(encoding, this.start, this.start + byteLength);
        this.discardPrefix(byteLength);
        return value;
      }
      discardPrefix(byteLength) {
        if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > this.length) {
          throw new RangeError("Prefix length exceeds retained bytes");
        }
        this.start += byteLength;
        this.length -= byteLength;
        if (this.length === 0) {
          this.start = 0;
        }
      }
      retainSuffix(maxBytes) {
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
          throw new RangeError("Suffix limit must be a non-negative safe integer");
        }
        if (this.length <= maxBytes) {
          return;
        }
        this.start += this.length - maxBytes;
        this.length = maxBytes;
        if (this.length === 0) {
          this.start = 0;
        }
      }
      toString(encoding = "utf8") {
        return this.storage.toString(encoding, this.start, this.start + this.length);
      }
      toBuffer() {
        return Buffer.from(this.storage.subarray(this.start, this.start + this.length));
      }
      takeString(encoding = "utf8") {
        const value = this.toString(encoding);
        this.clear();
        return value;
      }
      // Returns a view over the released storage, not a copy; the buffer never writes to it again.
      takeBuffer() {
        const value = this.storage.subarray(this.start, this.start + this.length);
        this.clear();
        return value;
      }
      clear() {
        this.storage = Buffer.alloc(0);
        this.start = 0;
        this.length = 0;
      }
      reclaimHeadRoom(required) {
        if (required * 2 <= this.storage.byteLength) {
          this.storage.copy(this.storage, 0, this.start, this.start + this.length);
        } else {
          const capacity = Math.max(required, Math.max(256, this.storage.byteLength * 2));
          const next = Buffer.allocUnsafe(capacity);
          this.storage.copy(next, 0, this.start, this.start + this.length);
          this.storage = next;
        }
        this.start = 0;
      }
    };
    exports2.GrowingByteBuffer = GrowingByteBuffer;
  }
});

// src/packages/process-host/dist/bounded-output-sink.js
var require_bounded_output_sink = __commonJS({
  "src/packages/process-host/dist/bounded-output-sink.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.createOutputSink = createOutputSink2;
    var node_buffer_1 = require("node:buffer");
    var growing_byte_buffer_1 = require_growing_byte_buffer();
    function createOutputSink2(maxBytes, outputCapture = "head") {
      const chunks = [];
      const tail = outputCapture === "tail" ? new growing_byte_buffer_1.GrowingByteBuffer() : void 0;
      let bytes = 0;
      const buffer = () => tail ? tail.toBuffer() : chunks.length === 0 ? node_buffer_1.Buffer.alloc(0) : chunks.length === 1 ? chunks[0] : node_buffer_1.Buffer.concat(chunks);
      return {
        buffer,
        write(raw) {
          const chunk = node_buffer_1.Buffer.isBuffer(raw) ? raw : node_buffer_1.Buffer.from(raw);
          const remaining = maxBytes - bytes;
          bytes += chunk.length;
          if (tail) {
            tail.appendRetainedSuffix(chunk, maxBytes);
            return;
          }
          if (remaining <= 0) {
            return;
          }
          chunks.push(chunk.length > remaining ? chunk.subarray(0, remaining) : chunk);
        },
        text: () => tail?.toString() ?? buffer().toString("utf8"),
        // Truncated JSONL can still parse as a valid, incomplete result.
        truncated: () => bytes > maxBytes
      };
    }
  }
});

// src/packages/process-host/dist/child-termination-reporter.js
var require_child_termination_reporter = __commonJS({
  "src/packages/process-host/dist/child-termination-reporter.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.createChildTerminationReporter = createChildTerminationReporter;
    function createChildTerminationReporter(callback, secondary) {
      let reported = false;
      const report = () => {
        if (reported) {
          return;
        }
        reported = true;
        callback?.();
        secondary?.();
      };
      return { report, reportIf: (confirmed) => confirmed ? report() : void 0 };
    }
  }
});

// src/packages/process-host/dist/run-process-sync.js
var require_run_process_sync = __commonJS({
  "src/packages/process-host/dist/run-process-sync.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.runProcessSync = runProcessSync2;
    var spawn_resolution_1 = require_spawn_resolution();
    var native_process_spawn_1 = require_native_process_spawn();
    var spawn_observer_1 = require_spawn_observer();
    var process_spec_1 = require_process_spec();
    function runProcessSync2(spec) {
      const resolved3 = (0, spawn_resolution_1.resolveSpawn)(spec, process.platform);
      return runResolvedProcessSync(spec, resolved3);
    }
    function runResolvedProcessSync(spec, resolved3) {
      const result = (0, native_process_spawn_1.spawnNativeProcessSync)(resolved3.file, resolved3.args, {
        ...resolved3.options,
        input: spec.input,
        timeout: spec.timeoutMs === null ? void 0 : spec.timeoutMs ?? process_spec_1.DEFAULT_PROCESS_TIMEOUT_MS,
        // Synchronous waits cannot escalate later when a child ignores SIGTERM.
        killSignal: "SIGKILL",
        maxBuffer: spec.maxOutputBytes ?? process_spec_1.DEFAULT_MAX_OUTPUT_BYTES,
        // Keep raw output without applying the nonexistent 'buffer' encoding to string stdin.
        encoding: null
      }, (0, spawn_observer_1.hasSpawnObserver)() ? spawn_observer_1.notifySpawnObserver : void 0);
      const timedOut = result.error ? "code" in result.error && result.error.code === "ETIMEDOUT" : false;
      if (result.error && !timedOut) {
        throw result.error;
      }
      return {
        code: result.status,
        signal: result.signal,
        stdout: spec.captureStdoutAsBytes ? "" : result.stdout?.toString("utf8") ?? "",
        ...spec.captureStdoutAsBytes ? { stdoutBytes: result.stdout ?? Buffer.alloc(0) } : {},
        stderr: spec.captureStderrAsBytes ? "" : result.stderr?.toString("utf8") ?? "",
        ...spec.captureStderrAsBytes ? { stderrBytes: result.stderr ?? Buffer.alloc(0) } : {},
        // ENOBUFS is rethrown above, so truncated output never reaches this result.
        outputTruncated: false,
        // SIGTERM can be deliberate; only ETIMEDOUT proves a timeout.
        timedOut
      };
    }
  }
});

// src/packages/process-host/dist/run-process.js
var require_run_process = __commonJS({
  "src/packages/process-host/dist/run-process.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.spawnProcess = exports2.setDefaultProcessLauncher = exports2.runProcessSync = void 0;
    exports2.runProcess = runProcess18;
    var spawn_process_1 = require_spawn_process();
    var posix_group_termination_1 = require_posix_group_termination();
    var process_tree_termination_1 = require_process_tree_termination();
    var windows_tree_kill_1 = require_windows_tree_kill();
    var bounded_output_sink_1 = require_bounded_output_sink();
    var child_termination_reporter_1 = require_child_termination_reporter();
    var process_spec_1 = require_process_spec();
    var BARRIER_UNVERIFIED_EXIT_GRACE_MS = 1e4;
    function runProcess18(spec, outputCapture = "head") {
      if (spec.signal?.aborted) {
        spec.onChildTerminated?.();
        spec.onTreeTerminationVerified?.();
        return Promise.resolve({ code: null, signal: null, stdout: "", stderr: "", timedOut: false });
      }
      const waitForPosixGroup = spec.terminationBarrier === "wait-for-posix-group";
      const maxOutputBytes = spec.maxOutputBytes ?? process_spec_1.DEFAULT_MAX_OUTPUT_BYTES;
      return new Promise((resolve8, reject) => {
        const terminationReporter = (0, child_termination_reporter_1.createChildTerminationReporter)(spec.onChildTerminated);
        const treeTerminationReporter = (0, child_termination_reporter_1.createChildTerminationReporter)(spec.onTreeTerminationVerified, terminationReporter.report);
        let started;
        try {
          started = (0, spawn_process_1.launchOrSpawnProcess)(spec, outputCapture);
        } catch (error) {
          treeTerminationReporter.report();
          return reject(error);
        }
        if (started.pending) {
          return resolve8(started.pending(treeTerminationReporter.report, (next) => runProcess18(next, outputCapture)));
        }
        const { child, launched } = started;
        const stdout = (0, bounded_output_sink_1.createOutputSink)(maxOutputBytes, outputCapture);
        const stderr = (0, bounded_output_sink_1.createOutputSink)(maxOutputBytes, outputCapture);
        let timedOut = false;
        let settled = false;
        let barrierStopping = false;
        let barrierAttemptComplete = false;
        let barrierTerminationVerified = false;
        let initialBarrierTermination;
        let deferredExit = null;
        let deferredClose = null;
        let deferredError = null;
        let rootExitedBeforeBarrier = false;
        const onGroupTerminated = () => {
          treeTerminationReporter.report();
          if (barrierStopping) {
            markBarrierTerminationVerified();
          }
        };
        launched?.ownedGroup?.onTerminated(onGroupTerminated);
        const nativeGroupTermination = launched?.ownedGroup ?? ((spec.terminationBarrier === true || waitForPosixGroup) && process.platform !== "win32" ? (0, posix_group_termination_1.createPosixGroupTermination)(child, onGroupTerminated, waitForPosixGroup) : void 0);
        const settle2 = (act) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          clearTimeout(graceTimer);
          clearTimeout(barrierDeadlineTimer);
          spec.signal?.removeEventListener("abort", onAbort);
          act();
        };
        child.stdout?.on("data", (chunk) => {
          stdout.write(chunk);
          if (spec.killOnOutputLimit && stdout.truncated()) {
            stopAndSettle();
          }
        });
        child.stderr?.on("data", (chunk) => {
          stderr.write(chunk);
          spec.onStderr?.(chunk);
          if (spec.killOnOutputLimit && stderr.truncated()) {
            stopAndSettle();
          }
          if (typeof spec.terminationBarrier === "object") {
            spec.terminationBarrier.observeStderr?.(chunk);
          }
        });
        for (const stream of [child.stdin, child.stdout, child.stderr]) {
          stream?.on("error", () => {
          });
        }
        let graceTimer;
        let barrierDeadlineTimer;
        const signalBarrierTree = (signal) => (typeof spec.terminationBarrier === "object" ? spec.terminationBarrier.signal(child, signal) : (0, process_tree_termination_1.signalProcessTree)(child, signal)).catch(() => false);
        const forceBarrierTree = () => (typeof spec.terminationBarrier === "object" ? spec.terminationBarrier.force(child) : (0, process_tree_termination_1.forceTerminateProcessTree)(child)).catch(() => false);
        const resolveFromClose = (code, signal) => settle2(() => resolve8({
          code,
          signal,
          stdout: spec.captureStdoutAsBytes ? "" : stdout.text(),
          ...spec.captureStdoutAsBytes ? { stdoutBytes: stdout.buffer() } : {},
          stderr: spec.captureStderrAsBytes ? "" : stderr.text(),
          ...spec.captureStderrAsBytes ? { stderrBytes: stderr.buffer() } : {},
          timedOut,
          outputTruncated: stdout.truncated() || stderr.truncated(),
          stdoutTruncated: stdout.truncated(),
          stderrTruncated: stderr.truncated()
        }));
        const settleBarrierOutcome = () => {
          const rootExit = deferredClose ?? deferredExit;
          if (deferredError) {
            return settle2(() => reject(deferredError));
          }
          resolveFromClose(rootExit?.code ?? null, rootExit?.signal ?? null);
        };
        const markBarrierTerminationVerified = () => {
          barrierAttemptComplete = true;
          barrierTerminationVerified = true;
          treeTerminationReporter.report();
          resolveBarrierIfSafe();
        };
        const killRootUnlessTreeKillInFlight = () => {
          if (!(0, windows_tree_kill_1.inFlightWindowsTreeKill)(child)) {
            (0, spawn_process_1.terminateChild)(child, "SIGKILL");
          }
        };
        const resolveBarrierIfSafe = () => {
          const rootExit = deferredClose ?? deferredExit;
          if (barrierTerminationVerified || !nativeGroupTermination && rootExitedBeforeBarrier && rootExit) {
            return settleBarrierOutcome();
          }
          if (!barrierAttemptComplete) {
            return;
          }
          barrierDeadlineTimer ??= setTimeout(settleBarrierOutcome, BARRIER_UNVERIFIED_EXIT_GRACE_MS);
          barrierDeadlineTimer.unref?.();
        };
        const stopAndSettle = () => {
          if (nativeGroupTermination) {
            if (barrierStopping) {
              return;
            }
            barrierStopping = true;
            void nativeGroupTermination.stop().then((verified) => {
              barrierAttemptComplete = true;
              barrierTerminationVerified = verified;
              resolveBarrierIfSafe();
            });
            return;
          }
          if (spec.terminationBarrier) {
            barrierStopping = true;
            initialBarrierTermination ??= signalBarrierTree();
            if (process.platform === "win32") {
              void (0, windows_tree_kill_1.inFlightWindowsTreeKill)(child)?.then((verdict) => verdict === "exited" && markBarrierTerminationVerified());
              void initialBarrierTermination.then((terminated) => terminated && markBarrierTerminationVerified());
            }
          } else {
            (0, spawn_process_1.terminateChild)(child);
          }
          graceTimer ??= setTimeout(() => {
            if (spec.terminationBarrier) {
              const initialTermination = initialBarrierTermination ?? Promise.resolve(false);
              if (process.platform === "win32") {
                if (typeof spec.terminationBarrier === "object") {
                  void Promise.all([initialTermination, forceBarrierTree()]).then(([initialTerminated, forceTerminated]) => {
                    barrierAttemptComplete = true;
                    barrierTerminationVerified = initialTerminated || forceTerminated;
                    treeTerminationReporter.reportIf(barrierTerminationVerified);
                    if (!barrierTerminationVerified) {
                      killRootUnlessTreeKillInFlight();
                    }
                    resolveBarrierIfSafe();
                  });
                  return;
                }
                void initialTermination.then((terminated) => {
                  if (!terminated) {
                    killRootUnlessTreeKillInFlight();
                  }
                  barrierAttemptComplete = true;
                  barrierTerminationVerified = terminated;
                  treeTerminationReporter.reportIf(barrierTerminationVerified);
                  resolveBarrierIfSafe();
                });
                return;
              }
              void Promise.all([initialTermination, forceBarrierTree()]).then(([_initialTerminated, forceTerminated]) => {
                barrierAttemptComplete = true;
                barrierTerminationVerified = forceTerminated;
                treeTerminationReporter.reportIf(barrierTerminationVerified);
                if (!barrierTerminationVerified) {
                  (0, spawn_process_1.terminateChild)(child, "SIGKILL");
                }
                resolveBarrierIfSafe();
              });
              return;
            }
            (0, spawn_process_1.terminateChild)(child, "SIGKILL");
            resolveFromClose(null, null);
          }, posix_group_termination_1.PROCESS_EXIT_GRACE_MS);
          graceTimer.unref?.();
        };
        let awaitingPid = launched !== null && child.pid === void 0;
        let stopDeferred = false;
        const requestStop = () => {
          if (!awaitingPid) {
            stopAndSettle();
            return;
          }
          if (stopDeferred) {
            return;
          }
          stopDeferred = true;
          launched?.withdrawPendingLaunch();
          graceTimer ??= setTimeout(() => resolveFromClose(null, null), posix_group_termination_1.PROCESS_EXIT_GRACE_MS);
          graceTimer.unref?.();
        };
        if (awaitingPid) {
          child.once("spawn", () => {
            awaitingPid = false;
            if (stopDeferred) {
              clearTimeout(graceTimer);
              graceTimer = void 0;
              stopAndSettle();
            }
          });
        }
        const timer = spec.timeoutMs === null ? void 0 : setTimeout(() => {
          timedOut = true;
          requestStop();
        }, spec.timeoutMs ?? process_spec_1.DEFAULT_PROCESS_TIMEOUT_MS);
        timer?.unref?.();
        const onAbort = () => requestStop();
        spec.signal?.addEventListener("abort", onAbort, { once: true });
        if (spec.signal?.aborted) {
          onAbort();
        }
        child.once("error", (error) => {
          treeTerminationReporter.reportIf(!child.pid);
          if (barrierStopping) {
            deferredError = error;
            resolveBarrierIfSafe();
            return;
          }
          settle2(() => reject(error));
        });
        child.once("exit", (code, signal) => {
          if (!barrierStopping) {
            rootExitedBeforeBarrier = true;
          }
          deferredExit = { code, signal };
          if (barrierStopping) {
            resolveBarrierIfSafe();
          }
        });
        child.once("close", (code, signal) => {
          deferredClose = { code, signal };
          if (nativeGroupTermination) {
            nativeGroupTermination.close();
          } else {
            ;
            (barrierStopping ? terminationReporter : treeTerminationReporter).report();
          }
          if (!barrierStopping) {
            rootExitedBeforeBarrier = true;
            return resolveFromClose(code, signal);
          }
          resolveBarrierIfSafe();
        });
        child.stdin?.end(spec.input);
      });
    }
    var run_process_sync_1 = require_run_process_sync();
    Object.defineProperty(exports2, "runProcessSync", { enumerable: true, get: function() {
      return run_process_sync_1.runProcessSync;
    } });
    var spawn_process_2 = require_spawn_process();
    Object.defineProperty(exports2, "setDefaultProcessLauncher", { enumerable: true, get: function() {
      return spawn_process_2.setDefaultProcessLauncher;
    } });
    Object.defineProperty(exports2, "spawnProcess", { enumerable: true, get: function() {
      return spawn_process_2.spawnProcess;
    } });
  }
});

// src/packages/process-host/dist/fork-process.js
var require_fork_process = __commonJS({
  "src/packages/process-host/dist/fork-process.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.forkProcess = forkProcess2;
    var node_child_process_1 = require("node:child_process");
    function forkProcess2(spec) {
      const options = {
        cwd: spec.cwd,
        env: spec.env,
        detached: spec.detached,
        stdio: spec.stdio,
        // Node treats an explicit undefined execPath differently from an absent key.
        ...spec.execPath ? { execPath: spec.execPath } : {},
        ...spec.execArgv ? { execArgv: [...spec.execArgv] } : {},
        ...spec.serialization ? { serialization: spec.serialization } : {}
      };
      return (0, node_child_process_1.fork)(spec.modulePath, [...spec.args ?? []], Object.assign({}, options, { windowsHide: true }));
    }
  }
});

// ../e.ts
var e_exports = {};
__export(e_exports, {
  authorizeWindowsCheckout: () => authorizeWindowsCheckout,
  removeWindowsCheckout: () => removeWindowsCheckout
});
module.exports = __toCommonJS(e_exports);

// src/shared/concurrency/promise-settlement-waiters.ts
var PromiseSettlementWaiters = class {
  constructor(promise, onSettled) {
    this.promise = promise;
    void this.promise.then(
      (value) => this.settle({ status: "fulfilled", value }, onSettled),
      (error) => this.settle({ status: "rejected", error }, onSettled)
    );
  }
  promise;
  waiters = /* @__PURE__ */ new Set();
  settlement = null;
  get waiterCount() {
    return this.waiters.size;
  }
  wait(options = {}) {
    if (options.signal?.aborted) {
      options.onAbandon?.("abort");
      return Promise.reject(options.createAbortError?.() ?? createDefaultAbortError());
    }
    if (this.settlement && !options.deferSettled) {
      return settleWaiterImmediately(this.settlement, options.onFulfilled);
    }
    return new Promise((resolve8, reject) => {
      let waiter;
      const abandon = (reason, error) => {
        if (!this.waiters.delete(waiter)) {
          return;
        }
        cleanupWaiter(waiter);
        options.onAbandon?.(reason);
        reject(error);
      };
      const onAbort = () => {
        const error = options.createAbortError?.() ?? createDefaultAbortError();
        if (options.abortInMicrotask) {
          queueMicrotask(() => abandon("abort", error));
        } else {
          abandon("abort", error);
        }
      };
      waiter = {
        ready: !options.deferSettled,
        resolve: resolve8,
        reject,
        onFulfilled: options.onFulfilled,
        signal: options.signal,
        onAbort
      };
      if (options.timeoutMs !== void 0) {
        waiter.timer = setTimeout(
          () => abandon(
            "timeout",
            options.createTimeoutError?.() ?? new Error("Promise settlement wait timed out")
          ),
          Math.max(1, options.timeoutMs)
        );
        const timer = waiter.timer;
        if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
          timer.unref();
        }
      }
      this.waiters.add(waiter);
      options.signal?.addEventListener("abort", onAbort, { once: true });
      if (options.signal?.aborted) {
        onAbort();
      }
      if (options.deferSettled) {
        queueMicrotask(() => {
          waiter.ready = true;
          const settlement = this.settlement;
          if (settlement && this.waiters.delete(waiter)) {
            cleanupWaiter(waiter);
            settleWaiter(settlement, waiter);
          }
        });
      }
    });
  }
  settle(settlement, onSettled) {
    if (this.settlement) {
      return;
    }
    this.settlement = settlement;
    for (const waiter of this.waiters) {
      if (!waiter.ready) {
        continue;
      }
      this.waiters.delete(waiter);
      cleanupWaiter(waiter);
      settleWaiter(settlement, waiter);
    }
    onSettled?.();
  }
};
var sharedWaiters = /* @__PURE__ */ new WeakMap();
function sharedPromiseSettlementWaiters(promise) {
  let waiters = sharedWaiters.get(promise);
  if (!waiters) {
    waiters = new PromiseSettlementWaiters(promise);
    sharedWaiters.set(promise, waiters);
  }
  return waiters;
}
function cleanupWaiter(waiter) {
  if (waiter.timer) {
    clearTimeout(waiter.timer);
  }
  waiter.signal?.removeEventListener("abort", waiter.onAbort);
}
function settleWaiter(settlement, waiter) {
  if (settlement.status === "rejected") {
    waiter.reject(settlement.error);
    return;
  }
  try {
    waiter.onFulfilled?.(settlement.value);
    waiter.resolve(settlement.value);
  } catch (error) {
    waiter.reject(error);
  }
}
function settleWaiterImmediately(settlement, onFulfilled) {
  return new Promise(
    (resolve8, reject) => settleWaiter(settlement, { resolve: resolve8, reject, onFulfilled })
  );
}
function createDefaultAbortError() {
  const error = new Error("Promise settlement wait aborted");
  error.name = "AbortError";
  return error;
}

// src/shared/concurrency/abort-signal-reason.ts
var normalizedAbortReasons = /* @__PURE__ */ new WeakMap();
function abortSignalReason(signal) {
  if (signal.reason instanceof Error) {
    return signal.reason;
  }
  let reason = normalizedAbortReasons.get(signal);
  if (!reason) {
    reason = Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
    normalizedAbortReasons.set(signal, reason);
  }
  return reason;
}
function throwIfSignalAborted(signal) {
  if (signal?.aborted) {
    throw abortSignalReason(signal);
  }
}
function waitForPromiseWithSignal(promise, signal) {
  if (!signal) {
    return promise;
  }
  return sharedPromiseSettlementWaiters(promise).wait({
    signal,
    deferSettled: true,
    createAbortError: () => abortSignalReason(signal)
  });
}

// src/main/git/worktrees/removal/windows-worktree-removal.ts
var import_node_path34 = require("node:path");

// src/main/filesystem/asar-transparent-fs.ts
var nodeFs = __toESM(require("node:fs"));
var import_node_module = require("node:module");
var import_node_util = require("node:util");
var resolved;
function loadOriginalFs() {
  try {
    return (0, import_node_module.createRequire)(__filename)("original-fs");
  } catch {
    return nodeFs;
  }
}
function nativeFs() {
  if (!resolved) {
    const fs = loadOriginalFs();
    resolved = {
      promises: fs.promises,
      stat: (0, import_node_util.promisify)(fs.stat),
      lstat: (0, import_node_util.promisify)(fs.lstat),
      realpath: (0, import_node_util.promisify)(fs.realpath.native)
    };
  }
  return resolved;
}
var rm = (path6, options) => nativeFs().promises.rm(path6, options);
var readdir = (path6) => nativeFs().promises.readdir(path6);
var readdirWithFileTypes = (path6) => nativeFs().promises.readdir(path6, { withFileTypes: true });
var unlink = (path6) => nativeFs().promises.unlink(path6);
var rename = (oldPath, newPath) => nativeFs().promises.rename(oldPath, newPath);
var rmdir = (path6) => nativeFs().promises.rmdir(path6);
var lstat = (path6) => nativeFs().lstat(path6);
var open = (path6, flags, mode) => nativeFs().promises.open(path6, flags, mode);
var lstatBigInt = (path6) => nativeFs().promises.lstat(path6, { bigint: true });

// src/main/filesystem/checkout-marker-file.ts
var import_node_fs = require("node:fs");

// src/shared/text/format-bytes.ts
function formatFileSize(bytes, rounding) {
  const kilobytes = rounding === "down" ? Math.floor(bytes / 1024) : Math.ceil(bytes / 1024);
  return kilobytes < 1024 ? `${kilobytes} KB` : formatMegabytesOrLarger(bytes, rounding);
}
function formatMegabytesOrLarger(bytes, rounding) {
  const megabytes = toTenths(bytes, 1024 ** 2, rounding);
  if (Number(megabytes) < 1024) {
    return `${megabytes} MB`;
  }
  const gigabytes = toTenths(bytes, 1024 ** 3, rounding);
  return Number(gigabytes) < 1024 ? `${gigabytes} GB` : `${toTenths(bytes, 1024 ** 4, rounding)} TB`;
}
function toTenths(bytes, unitBytes, rounding) {
  if (rounding === void 0) {
    return (bytes / unitBytes).toFixed(1);
  }
  const tenths = bytes * 10 / unitBytes;
  return ((rounding === "up" ? Math.ceil(tenths) : Math.floor(tenths)) / 10).toFixed(1);
}

// src/shared/file-content/node-bounded-file-reader.ts
var MIN_GROWTH_BYTES = 64 * 1024;
var NodeFileReadTooLargeError = class extends Error {
  constructor(observedBytes, maxBytes) {
    super(
      `File too large: ${formatFileSize(observedBytes)} exceeds ${formatFileSize(maxBytes)} limit`
    );
    this.observedBytes = observedBytes;
    this.maxBytes = maxBytes;
    this.name = "NodeFileReadTooLargeError";
  }
  observedBytes;
  maxBytes;
};
var NodeFileNotRegularError = class extends Error {
  constructor() {
    super("Expected a regular file");
    this.name = "NodeFileNotRegularError";
  }
};
function validateSize(size, maxBytes) {
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new Error("File has an invalid byte size");
  }
  if (size > maxBytes) {
    throw new NodeFileReadTooLargeError(size, maxBytes);
  }
}
async function readNodeFileHandleWithinLimit(handle, maxBytes, options = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError("File read limit must be a non-negative safe integer");
  }
  options.signal?.throwIfAborted();
  const stats = await handle.stat();
  options.signal?.throwIfAborted();
  if (options.regularFileOnly && !stats.isFile()) {
    throw new NodeFileNotRegularError();
  }
  if (options.window) {
    validateSize(stats.size, Number.MAX_SAFE_INTEGER);
    const { offset: offset2, length = stats.size - options.window.offset } = options.window;
    if (!Number.isSafeInteger(offset2) || offset2 < 0 || !Number.isSafeInteger(length) || length < 0) {
      throw new RangeError("File read window must contain non-negative safe integers");
    }
    validateSize(length, maxBytes);
    if (offset2 > stats.size || length > stats.size - offset2) {
      throw new Error("File is smaller than the requested window");
    }
    const buffer2 = Buffer.allocUnsafe(length);
    let read2 = 0;
    while (read2 < length) {
      options.signal?.throwIfAborted();
      const { bytesRead } = await handle.read(buffer2, read2, length - read2, offset2 + read2);
      options.signal?.throwIfAborted();
      if (bytesRead === 0) {
        throw new Error("File is smaller than the requested window");
      }
      read2 += bytesRead;
    }
    return { buffer: buffer2, stats };
  }
  validateSize(stats.size, maxBytes);
  let buffer = Buffer.allocUnsafe(stats.size || Math.min(MIN_GROWTH_BYTES, maxBytes));
  let offset = 0;
  while (true) {
    options.signal?.throwIfAborted();
    while (offset < buffer.length) {
      const { bytesRead: bytesRead2 } = await handle.read(buffer, offset, buffer.length - offset, offset);
      options.signal?.throwIfAborted();
      if (bytesRead2 === 0) {
        return { buffer: buffer.subarray(0, offset), stats };
      }
      offset += bytesRead2;
    }
    const probe = Buffer.allocUnsafe(1);
    const { bytesRead } = await handle.read(probe, 0, 1, offset);
    options.signal?.throwIfAborted();
    if (bytesRead === 0) {
      return { buffer: buffer.subarray(0, offset), stats };
    }
    if (offset >= maxBytes) {
      throw new NodeFileReadTooLargeError(offset + bytesRead, maxBytes);
    }
    const nextCapacity = Math.min(
      maxBytes,
      Math.max(MIN_GROWTH_BYTES, buffer.length * 2, offset + bytesRead)
    );
    const expanded = Buffer.allocUnsafe(nextCapacity);
    buffer.copy(expanded, 0, 0, offset);
    expanded[offset] = probe[0];
    buffer = expanded;
    offset += bytesRead;
  }
}

// src/shared/git/metadata/gitdir-marker-payload.ts
var MAX_GITFILE_BYTES = 1 << 20;
var ASCII_PADDING = " 	\v\f\r";
function parseGitdirMarkerPayload(content) {
  const payload = content.match(/^gitdir:([^\n]*)/i)?.[1];
  if (payload === void 0) {
    return null;
  }
  let start = 0;
  let end = payload.length;
  while (start < end && ASCII_PADDING.includes(payload[start])) {
    start += 1;
  }
  while (end > start && ASCII_PADDING.includes(payload[end - 1])) {
    end -= 1;
  }
  return payload.slice(start, end) || null;
}

// src/main/filesystem/checkout-marker-file.ts
var MetadataChangedError = class extends Error {
};
function sameFile(before, after) {
  return before.dev === after.dev && before.ino === after.ino && before.ctimeNs === after.ctimeNs && before.size === after.size;
}
async function readCheckoutMarkerFile(path6, entry) {
  if (!entry.isFile() || entry.size > MAX_GITFILE_BYTES) {
    return { kind: "other" };
  }
  try {
    const buffer = await readCheckoutMetadata(path6, entry);
    const after = await lstatBigInt(path6);
    if (!after.isFile()) {
      return { kind: "other" };
    }
    if (!sameFile(entry, after)) {
      return { kind: "changed" };
    }
    const gitdir = parseGitdirMarkerPayload(buffer.toString("utf8"));
    return gitdir && !gitdir.includes("\0") ? { kind: "file", gitdir } : { kind: "other" };
  } catch (error) {
    if (error instanceof MetadataChangedError) {
      return { kind: "changed" };
    }
    if (error instanceof NodeFileReadTooLargeError || error instanceof NodeFileNotRegularError) {
      return { kind: "other" };
    }
    throw error;
  }
}
async function readCheckoutMetadata(path6, entry) {
  const flags = import_node_fs.constants.O_RDONLY | (process.platform === "win32" ? 0 : import_node_fs.constants.O_NONBLOCK);
  const handle = await open(path6, flags);
  try {
    const { buffer, stats } = await readNodeFileHandleWithinLimit(handle, MAX_GITFILE_BYTES, {
      regularFileOnly: true
    });
    if (entry) {
      if (!sameFile(entry, await handle.stat({ bigint: true })) || BigInt(buffer.length) !== entry.size) {
        throw new MetadataChangedError("Git marker changed while reading.");
      }
    } else {
      const after = await handle.stat();
      if (buffer.length !== stats.size || after.size !== stats.size || after.ctimeMs !== stats.ctimeMs) {
        throw new MetadataChangedError("Git metadata changed while reading.");
      }
    }
    return buffer;
  } finally {
    await handle.close();
  }
}

// src/shared/git/commands/git-command-classification.ts
var ALWAYS_READ_SUBCOMMANDS = /* @__PURE__ */ new Set([
  "blame",
  "cat-file",
  "check-attr",
  "check-ref-format",
  "check-ignore",
  "describe",
  "diff",
  "diff-files",
  "diff-index",
  "diff-tree",
  "for-each-ref",
  "grep",
  "log",
  "ls-files",
  "ls-tree",
  "merge-base",
  "name-rev",
  "patch-id",
  "rev-list",
  "rev-parse",
  "show",
  "show-ref",
  "status",
  "var"
]);
var READ_FLAG_SUBCOMMANDS = {
  branch: /* @__PURE__ */ new Set([
    "--list",
    "-l",
    "--show-current",
    "--contains",
    "--points-at",
    "--all",
    "-a",
    "--remotes",
    "-r"
  ]),
  config: /* @__PURE__ */ new Set(["--get", "--get-all", "--get-regexp", "--get-urlmatch", "--list", "-l"])
};
var BRANCH_MUTATION_FLAGS = /* @__PURE__ */ new Set([
  "--copy",
  "--create-reflog",
  "--delete",
  "--edit-description",
  "--force",
  "--move",
  "--no-create-reflog",
  "--no-track",
  "--recurse-submodules",
  "--set-upstream-to",
  "--track",
  "--unset-upstream"
]);
var BRANCH_MUTATION_SHORT_FLAGS = /* @__PURE__ */ new Set(["c", "C", "d", "D", "f", "m", "M", "t", "u"]);
function hasBranchMutationFlag(args) {
  return args.some((arg) => {
    const flag = arg.split("=")[0];
    if (BRANCH_MUTATION_FLAGS.has(flag)) {
      return true;
    }
    return /^-[^-]/.test(flag) && flag.slice(1).split("").some((part) => BRANCH_MUTATION_SHORT_FLAGS.has(part));
  });
}
var READ_ACTION_SUBCOMMANDS = {
  "fsmonitor--daemon": /* @__PURE__ */ new Set(["status"]),
  reflog: /* @__PURE__ */ new Set(["show"]),
  remote: /* @__PURE__ */ new Set(["get-url"]),
  submodule: /* @__PURE__ */ new Set(["status"]),
  worktree: /* @__PURE__ */ new Set(["list"])
};
var BARE_FORM_IS_READ = /* @__PURE__ */ new Set(["reflog", "remote", "submodule"]);
var GIT_GLOBAL_OPTIONS_WITH_VALUE = /* @__PURE__ */ new Set([
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--exec-path"
]);
function findGitSubcommandIndex(args) {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (GIT_GLOBAL_OPTIONS_WITH_VALUE.has(arg)) {
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      continue;
    }
    return index;
  }
  return -1;
}
function hasLeadingGitConfig(args, subcommandIndex, key2) {
  for (let index = 0; index + 1 < subcommandIndex; index += 1) {
    if (args[index] === "-c") {
      if (key2.test(args[index + 1])) {
        return true;
      }
      index += 1;
    }
  }
  return false;
}
function isWslDirectGitReadCommand(args) {
  const subcommandIndex = findGitSubcommandIndex(args);
  if (subcommandIndex === -1) {
    return false;
  }
  const subcommand = args[subcommandIndex];
  if (ALWAYS_READ_SUBCOMMANDS.has(subcommand)) {
    return true;
  }
  const rest = args.slice(subcommandIndex + 1);
  if (subcommand === "hash-object") {
    for (let index = 0; index < rest.length; index += 1) {
      const arg = rest[index];
      if (arg === "--") {
        break;
      }
      if (arg === "-t" || arg === "--path") {
        index += 1;
        continue;
      }
      if (arg === "-w" || arg.startsWith("-") && !arg.startsWith("--") && !arg.startsWith("-t") && arg.includes("w")) {
        return false;
      }
    }
    return true;
  }
  if (subcommand === "symbolic-ref") {
    if (rest.some((arg) => arg === "-d" || arg === "--delete" || arg === "-m")) {
      return false;
    }
    return rest.filter((arg) => arg !== "--" && !arg.startsWith("-")).length <= 1;
  }
  if (subcommand === "branch" && hasBranchMutationFlag(rest)) {
    return false;
  }
  const readActions = READ_ACTION_SUBCOMMANDS[subcommand];
  if (readActions) {
    const action = rest.find((arg) => !arg.startsWith("-"));
    if (!action) {
      return BARE_FORM_IS_READ.has(subcommand);
    }
    if (subcommand === "remote" && action === "show") {
      return rest.includes("-n");
    }
    return readActions.has(action);
  }
  const readFlags = READ_FLAG_SUBCOMMANDS[subcommand];
  return Boolean(readFlags && rest.some((arg) => readFlags.has(arg.split("=")[0])));
}
var NETWORK_SUBCOMMANDS = /* @__PURE__ */ new Set(["fetch", "pull", "push", "clone", "ls-remote"]);
function positionalAction(args, subcommandIndex) {
  return args.slice(subcommandIndex + 1).find((arg) => !arg.startsWith("-"));
}
function classifyGitCommand(args) {
  const subcommandIndex = findGitSubcommandIndex(args);
  if (subcommandIndex === -1) {
    return "read";
  }
  const subcommand = args[subcommandIndex];
  if (NETWORK_SUBCOMMANDS.has(subcommand)) {
    return "network";
  }
  const action = positionalAction(args, subcommandIndex);
  if (subcommand === "submodule" && action === "update" || subcommand === "remote" && action === "update") {
    return "network";
  }
  return isWslDirectGitReadCommand(args) ? "read" : "other";
}

// src/shared/git/commands/git-command-timeout.ts
var GIT_READ_TIMEOUT_MS = 12e4;
var GitCommandTimeoutError = class extends Error {
  timeoutMs;
  constructor(timeoutMs) {
    super("git timed out.");
    this.name = "GitCommandTimeoutError";
    this.timeoutMs = timeoutMs;
  }
};
function gitCommandTimeoutMs(args, explicitTimeoutMs, defaultReadTimeoutMs = GIT_READ_TIMEOUT_MS) {
  return explicitTimeoutMs ?? (classifyGitCommand(args) === "read" || isMergeTree(args) ? defaultReadTimeoutMs : void 0);
}
function isMergeTree(args) {
  return args[findGitSubcommandIndex(args)] === "merge-tree";
}

// src/shared/git/commands/git-command-failure-text.ts
function readGitCommandFailureStderr(error) {
  if (typeof error !== "object" || error === null || !("stderr" in error)) {
    return null;
  }
  if (typeof error.stderr === "string") {
    return error.stderr;
  }
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(error.stderr)) {
    return error.stderr.toString("utf8");
  }
  return null;
}
function isGitUsageExitError(error) {
  return typeof error === "object" && error !== null && "code" in error && String(error.code) === "129";
}

// src/main/git/worktrees/worktree-operation-options.ts
var WORKTREE_ADD_TIMEOUT_MAX_MS = 30 * 6e4;
var WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS = 3e4;
var WORKTREE_LIST_TIMEOUT_MS = 3e4;
var WORKTREE_CREATE_PREPARATION_TTL_MS = 5 * 6e4;
var WORKTREE_PREPARATION_OVERHEAD_BUDGET_MS = 5 * 6e4;
function gitExecOptions(cwd, options = {}) {
  return {
    cwd,
    ...options.wslDistro ? { wslDistro: options.wslDistro } : {},
    ...options.signal ? { signal: options.signal } : {},
    ...options.timeout ? { timeout: options.timeout } : {},
    ...options.admissionTier ? { admissionTier: options.admissionTier } : {},
    ...options.spawnOnWorkerThread ? { spawnOnWorkerThread: true } : {},
    ...options.canStart ? { canStart: options.canStart } : {},
    ...options.observeChildTermination ? { observeChildTermination: options.observeChildTermination } : {}
  };
}
function getErrorCode(error) {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : void 0;
}

// src/shared/worktree/removal/removal.ts
function unregisteredFolderRefusal(worktreePath) {
  return new Error(
    `${worktreePath} is no longer a Git worktree, so its folder was left on disk. Remove the remaining folder yourself, then retry deletion to finish cleanup.`
  );
}
var CheckoutIdentityRefusal = class extends Error {
};
function differentCheckoutAtPathError(worktreePath) {
  return new CheckoutIdentityRefusal(
    `A different checkout is now at ${worktreePath}; Orca left it in place. Delete it again to remove it.`
  );
}
var LOCKED_WORKTREE_REMOVAL_PREFIX = "Worktree is locked by Git.";
function createLockedWorktreeRemovalError(lockReason) {
  const reason = lockReason?.trim();
  return new Error(
    reason ? `${LOCKED_WORKTREE_REMOVAL_PREFIX} Lock reason: ${reason}. Run git worktree unlock <worktree-path> from its repository, then retry deletion.` : `${LOCKED_WORKTREE_REMOVAL_PREFIX} Run git worktree unlock <worktree-path> from its repository, then retry deletion.`
  );
}
function assertWorktreeUnlockedForRemoval(worktree) {
  if (worktree?.locked) {
    throw createLockedWorktreeRemovalError(worktree.lockReason);
  }
}
var DIRTY_WORKTREE_REMOVAL_DETAIL = "Worktree has uncommitted or untracked changes.";
var SUBMODULE_DIRTY_REMOVAL_DETAIL = "Worktree has uncommitted or untracked changes, and it contains submodules.";
var SUBMODULE_REMOVAL_REFUSAL = "This checkout contains submodule repositories, and Git refuses to remove it without force (working trees containing submodules cannot be moved or removed). Force also deletes anything in those submodules that was never pushed: commits, local branches and stashes.";

// src/main/filesystem/host-tree-removal.ts
var import_node_path4 = require("node:path");

// src/main/filesystem/windows-held-entry.ts
var import_node_path = require("node:path");
async function assertNothingHeldOnWindows(root) {
  if (process.platform !== "win32" || !await hasOpenEntries(root)) {
    return;
  }
  const folders = [root];
  for (let folder = folders.pop(); folder !== void 0; folder = folders.pop()) {
    for (const entry of await readdirWithFileTypes(folder).catch(() => [])) {
      const path6 = (0, import_node_path.join)(folder, entry.name);
      if (await hasOpenEntries(path6) && entry.isDirectory()) {
        folders.push(path6);
      }
    }
  }
}
async function hasOpenEntries(path6) {
  try {
    await rename(path6, path6);
    return false;
  } catch (error) {
    if (getErrorCode(error) === "EBUSY") {
      throw error;
    }
    return true;
  }
}

// src/shared/file-access/wsl-paths.ts
var SLASH_CHAR_CODE = "/".charCodeAt(0);
var BACKSLASH_CHAR_CODE = "\\".charCodeAt(0);
function isPathSeparatorCharCode(charCode) {
  return charCode === SLASH_CHAR_CODE || charCode === BACKSLASH_CHAR_CODE;
}
function startsWithTwoPathSeparators(path6) {
  return isPathSeparatorCharCode(path6.charCodeAt(0)) && isPathSeparatorCharCode(path6.charCodeAt(1));
}
function parseWslUncPath(path6) {
  if (!startsWithTwoPathSeparators(path6)) {
    return null;
  }
  const normalized = path6.includes("\\") ? path6.replace(/\\/g, "/") : path6;
  const match = normalized.match(/^\/\/(?:[?.]\/UNC\/)?(wsl\.localhost|wsl\$)\/([^/]+)(\/.*)?$/i);
  if (!match) {
    return null;
  }
  return {
    distro: match[2],
    linuxPath: match[3] ? fromWindowsWslNameChars(match[3]) : "/"
  };
}
var WINDOWS_WSL_NAME_CHAR_STAND_INS = /[\uF05C\uF03A\uF02A\uF03F\uF022\uF03C\uF03E\uF07C]/g;
function fromWindowsWslNameChars(windowsTail) {
  return windowsTail.replace(
    WINDOWS_WSL_NAME_CHAR_STAND_INS,
    (char) => String.fromCharCode(char.charCodeAt(0) - 61440)
  );
}
function isWslUncPath(path6) {
  return parseWslUncPath(path6) !== null;
}
function toWindowsWslPath(linuxPath, distro) {
  return toWindowsWslDrivePath(linuxPath) ?? toWindowsWslUncPath(linuxPath, distro);
}
function toWindowsWslUncPath(linuxPath, distro) {
  return `\\\\wsl.localhost\\${distro}${linuxPath === "/" ? "\\" : toWindowsWslNameChars(linuxPath).replace(/\//g, "\\")}`;
}
function toWindowsWslNameChars(linuxPath) {
  return linuxPath.replace(
    /[\\:*?"<>|]/g,
    (char) => String.fromCharCode(61440 + char.charCodeAt(0))
  );
}
function foldWslUncPathCaseInsensitiveParts(path6) {
  const parsed = parseWslUncPath(path6);
  if (!parsed) {
    return null;
  }
  const linuxPath = /^\/mnt\/[a-zA-Z](?:\/|$)/.test(parsed.linuxPath) ? parsed.linuxPath.toLowerCase() : parsed.linuxPath;
  return `//wsl.localhost/${parsed.distro.toLowerCase()}${linuxPath === "/" ? "" : linuxPath}`;
}
function toWslExecutionSpace(path6) {
  return parseWslUncPath(path6)?.linuxPath ?? path6;
}
var DRVFS_LINUX_PATH = /^\/mnt\/[a-z](?:\/|$)/;
function isDrvfsLinuxPath(linuxPath) {
  return DRVFS_LINUX_PATH.test(linuxPath);
}
var WINDOWS_DRIVE_MOUNT = /^\/mnt\/[a-z](\/|$)/i;
function wslUncPathSubject(path6) {
  const parsed = parseWslUncPath(path6);
  return parsed ? { distro: parsed.distro, drive: WINDOWS_DRIVE_MOUNT.test(parsed.linuxPath) } : null;
}
function wslHostMovableDistroOfPath(path6) {
  const subject = wslUncPathSubject(path6);
  return subject && !subject.drive ? subject.distro : null;
}
function toWindowsWslDrivePath(linuxPath) {
  const match = linuxPath.match(/^\/mnt\/([a-z])(\/.*)?$/);
  if (!match) {
    return null;
  }
  let depth = 0;
  for (const segment of (match[2] ?? "").split("/")) {
    if (segment === "..") {
      if (depth === 0) {
        return null;
      }
      depth -= 1;
    } else if (segment && segment !== ".") {
      depth += 1;
    }
  }
  const tail = toWindowsWslNameChars(match[2] ?? "").replace(/\//g, "\\");
  return `${match[1].toUpperCase()}:${tail || "\\"}`;
}
function uncRouteKey(cwd) {
  if (!startsWithTwoPathSeparators(cwd) || process.platform !== "win32" && !cwd.startsWith("\\\\")) {
    return null;
  }
  const wslInfo = parseWslUncPath(cwd);
  if (wslInfo) {
    return `wsl:${wslInfo.distro.trim().toLowerCase()}`;
  }
  const server = cwd.slice(2).split(/[\\/]/, 1)[0];
  return `unc:${server.toLowerCase()}`;
}
function wslDistroForCommand(cwd, override) {
  if (process.platform !== "win32") {
    return null;
  }
  return (cwd ? parseWslUncPath(cwd)?.distro : void 0) ?? override ?? null;
}

// src/shared/file-access/cross-platform-path.ts
var SLASH_CHAR_CODE2 = "/".charCodeAt(0);
function isWindowsAbsolutePathLike(value) {
  const c0 = value.charCodeAt(0);
  const c1 = value.charCodeAt(1);
  if (c0 === 47 || c0 === 92) {
    return c1 === c0;
  }
  const c2 = value.charCodeAt(2);
  return c1 === 58 && (c2 === 47 || c2 === 92) && (c0 >= 65 && c0 <= 90 || c0 >= 97 && c0 <= 122);
}
function foldDarwinPrivateTmp(normalizedPosixPath, platform) {
  if (platform !== "darwin") {
    return normalizedPosixPath;
  }
  if (normalizedPosixPath === "/private/tmp") {
    return "/tmp";
  }
  return normalizedPosixPath.startsWith("/private/tmp/") ? normalizedPosixPath.slice("/private".length) : normalizedPosixPath;
}
function normalizeRuntimePathSeparators(value) {
  const normalized = collapseRuntimePathSlashes(
    value.includes("\\") ? value.replace(/\\/g, "/") : value
  );
  if (value.startsWith("\\\\") || value.startsWith("//")) {
    return `//${normalized.replace(/^\/+/, "")}`;
  }
  return normalized;
}
function collapseRuntimePathSlashes(value) {
  return value.includes("//") ? value.replace(/\/+/g, "/") : value;
}
function normalizeRuntimePathForComparison(rawValue) {
  return normalizePathForComparison(rawValue, true, true);
}
function isLocalWindowsPathLike(value, treatForwardDoubleSlashAsUnc) {
  if (treatForwardDoubleSlashAsUnc) {
    return isWindowsAbsolutePathLike(value);
  }
  return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\/]+\\[^\\/]+/.test(value) || /^\/\/(?:wsl\.localhost|wsl\$)\/[^/]+/i.test(value);
}
function normalizePathForComparison(rawValue, foldUnicode, treatForwardDoubleSlashAsUnc) {
  const value = foldUnicode ? rawValue.normalize("NFC") : rawValue;
  const isWindowsPath = isLocalWindowsPathLike(value, treatForwardDoubleSlashAsUnc);
  const normalized = trimRuntimePathTrailingSlash(
    isWindowsPath ? normalizeRuntimePathSeparators(value) : collapseRuntimePathSlashes(value)
  );
  if (!isWindowsPath) {
    return normalized;
  }
  if (normalized.charCodeAt(0) === SLASH_CHAR_CODE2 && normalized.charCodeAt(1) === SLASH_CHAR_CODE2) {
    const wslUnc = normalized.match(/^\/\/(?:wsl\.localhost|wsl\$)\/([^/]+)(\/[\s\S]*)?$/i);
    if (wslUnc) {
      return `//wsl/${wslUnc[1].toLowerCase()}${wslUnc[2] ?? ""}`;
    }
  }
  return normalized.toLowerCase();
}
function isRuntimePathAbsolute(value, pathFlavor = isWindowsPathFlavor(value) ? "windows" : "posix") {
  if (pathFlavor === "windows") {
    return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\") || value.startsWith("/");
  }
  return value.startsWith("/");
}
function resolveRuntimePath(basePath, targetPath, pathFlavor = isWindowsPathFlavor(basePath) || isWindowsPathFlavor(targetPath) ? "windows" : "posix") {
  if (pathFlavor === "windows" && targetPath.startsWith("\\") && !targetPath.startsWith("\\\\")) {
    const { root } = splitRuntimePathRoot(normalizeRuntimePathSeparators(basePath), "windows");
    return normalizeRuntimePathDots(`${root || "/"}${targetPath.slice(1)}`, "windows");
  }
  if (isRuntimePathAbsolute(targetPath, pathFlavor)) {
    return normalizeRuntimePathDots(targetPath, pathFlavor);
  }
  const normalizedBase = pathFlavor === "windows" ? normalizeRuntimePathSeparators(basePath) : basePath;
  return normalizeRuntimePathDots(
    `${trimRuntimePathTrailingSlash(normalizedBase)}/${targetPath}`,
    pathFlavor
  );
}
function isPosixAbsolutePath(value) {
  return value.startsWith("/") && !value.startsWith("//");
}
function isPathInsideOrEqual(rootPath, candidatePath) {
  const root = normalizeRuntimePathForComparison(rootPath);
  const candidate = normalizeRuntimePathForComparison(candidatePath);
  if (candidate === root) {
    return true;
  }
  if (root === "/" || /^[a-z]:\/$/i.test(root)) {
    return candidate.startsWith(root);
  }
  return candidate.startsWith(root) && candidate.charCodeAt(root.length) === SLASH_CHAR_CODE2;
}
function trimRuntimePathTrailingSlash(value) {
  if (!value.endsWith("/")) {
    return value;
  }
  if (value === "/" || /^[A-Za-z]:\/$/.test(value)) {
    return value;
  }
  return value.replace(/\/+$/, "");
}
function isWindowsPathFlavor(value) {
  return /^[A-Za-z]:[\\/]/.test(value) || value.includes("\\") || value.startsWith("//");
}
function normalizeRuntimePathDots(value, pathFlavor) {
  const normalized = pathFlavor === "windows" ? normalizeRuntimePathSeparators(value) : value;
  const { root, rest } = splitRuntimePathRoot(normalized, pathFlavor);
  const segments = [];
  for (const segment of rest.split("/")) {
    if (!segment || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (segments.length > 0 && segments.at(-1) !== "..") {
        segments.pop();
      } else if (!root) {
        segments.push(segment);
      }
      continue;
    }
    segments.push(segment);
  }
  const suffix = segments.join("/");
  if (!root) {
    return suffix || ".";
  }
  return suffix ? `${root}${suffix}` : trimRuntimePathTrailingSlash(root);
}
function splitRuntimePathRoot(value, pathFlavor) {
  if (pathFlavor === "windows") {
    const drive = value.match(/^([A-Za-z]:)(?:\/|$)/);
    if (drive) {
      return { root: `${drive[1]}/`, rest: value.slice(drive[0].length) };
    }
    if (value.startsWith("//")) {
      const parts = value.slice(2).split("/");
      if (parts.length >= 2 && parts[0] && parts[1]) {
        const root = `//${parts[0]}/${parts[1]}/`;
        return { root, rest: parts.slice(2).join("/") };
      }
      return { root: "//", rest: value.slice(2) };
    }
    if (value.startsWith("/")) {
      return { root: "/", rest: value.slice(1) };
    }
  }
  if (value.startsWith("/")) {
    return { root: "/", rest: value.slice(1) };
  }
  return { root: "", rest: value };
}

// src/shared/file-write/windows-transient-lock-removal.ts
var import_promises = require("node:fs/promises");
var import_promises2 = require("node:timers/promises");
var WINDOWS_REMOVE_PASS_DELAYS_MS = [250, 500, 1e3, 2e3];
function isTransientWindowsLockError(error) {
  if (process.platform !== "win32" || typeof error !== "object" || error === null) {
    return false;
  }
  const code = "code" in error && typeof error.code === "string" ? error.code : void 0;
  if (code && ["EBUSY", "ENOTEMPTY", "EPERM"].includes(code)) {
    return true;
  }
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  return /directory not empty|resource busy|operation not permitted/i.test(message);
}
async function removeTree(targetPath, options = {}) {
  if (targetPath === "") {
    return;
  }
  const rm2 = options.rm ?? import_promises.rm;
  const passDelays = process.platform === "win32" ? WINDOWS_REMOVE_PASS_DELAYS_MS : [];
  for (let attempt = 0; ; attempt += 1) {
    options.signal?.throwIfAborted();
    try {
      await rm2(targetPath, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt >= passDelays.length || !isTransientWindowsLockError(error)) {
        throw error;
      }
    }
    await (0, import_promises2.setTimeout)(passDelays[attempt], void 0, { signal: options.signal });
  }
}

// src/main/filesystem/host-tree-removal-failure.ts
var import_node_path3 = require("node:path");

// src/shared/execution-host/execution-host.ts
var LOCAL_EXECUTION_HOST_ID = "local";
var LOCAL_PARSED_EXECUTION_HOST = Object.freeze({
  kind: "local",
  id: LOCAL_EXECUTION_HOST_ID
});

// src/shared/file-access/windows-path-access.ts
function stripWin32LongPathPrefix(path6) {
  if (/^\\\\\?\\UNC\\/i.test(path6)) {
    return `\\\\${path6.slice("\\\\?\\UNC\\".length)}`;
  }
  return /^\\\\\?\\[A-Za-z]:/.test(path6) ? path6.slice("\\\\?\\".length) : path6;
}

// src/main/wsl/filesystem/unc-path-access.ts
var import_process_host2 = __toESM(require_run_process());

// src/shared/agent-hook-listener/providers/claude/claude-hook-plugin.ts
var ORCA_ENCODED_HOOK_LEAD = "JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9";
var CLAUDE_MANAGED_HOOK_COMMAND_PATTERN = String.raw`\.orca.{1,2}agent-hooks.{1,2}claude-hook\.|orca-agent-hook\.exe|[^}]/System32/[^}]*-EncodedCommand ${ORCA_ENCODED_HOOK_LEAD}`;
var CLAUDE_MANAGED_HOOK_FINDSTR_PATTERNS = [
  "[.]orca.agent-hooks.claude-hook[.]",
  "[.]orca..agent-hooks..claude-hook[.]",
  "orca-agent-hook[.]exe",
  `[^}]/System32/[^}]*-EncodedCommand ${ORCA_ENCODED_HOOK_LEAD}`
];

// src/shared/shell/launch/agents/codex-shell-function.ts
var CODEX_SHARED_SERVER_ARGS = ["agents", "queue", "--remote"];
var CODEX_NO_DAEMON_SKIP_ARGS = [...CODEX_SHARED_SERVER_ARGS, "--no-daemon"];
var argPattern = (args) => `^(${args.join("|")}|--remote=.*)$`;
var CODEX_SHARED_SERVER_ARG_PATTERN = argPattern(CODEX_SHARED_SERVER_ARGS);
var CODEX_NO_DAEMON_SKIP_ARG_PATTERN = argPattern(CODEX_NO_DAEMON_SKIP_ARGS);

// src/shared/shell/launch/posix-stdout-fence.ts
function nextPosixStdoutFenceNonce() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}
function buildPosixStdoutFence(command, label, nonce = nextPosixStdoutFenceNonce()) {
  const { printBegin, printEnd, ...markers } = fenceMarkers(label, nonce);
  return {
    ...markers,
    command: [
      // Markers are [A-Za-z0-9_] only, so they need no quoting.
      `printf %s ${printBegin.join(" ")}`,
      command,
      "_orca_capture_status=$?",
      `printf %s ${printEnd.join(" ")}`,
      "exit $_orca_capture_status"
    ].join("\n")
  };
}
function fenceMarkers(label, nonce) {
  const beginPrefix = `__ORCA_${label}_CAPTURE_BEGIN_`;
  const endPrefix = `__ORCA_${label}_CAPTURE_END_`;
  const begin = `${beginPrefix}${nonce}__`;
  const end = `${endPrefix}${nonce}__`;
  return {
    beginMarker: begin,
    endMarker: end,
    // Split markers so command echoes from ps/set -v cannot be mistaken for emitted fences.
    printBegin: [beginPrefix, `${nonce}__`],
    printEnd: [endPrefix, `${nonce}__`],
    readStdout: (stdout) => {
      const beginIndex = stdout.lastIndexOf(begin);
      if (beginIndex === -1) {
        return null;
      }
      const payloadStart = beginIndex + begin.length;
      const endIndex = stdout.indexOf(end, payloadStart);
      return endIndex === -1 ? stdout.slice(payloadStart) : stdout.slice(payloadStart, endIndex);
    }
  };
}

// src/shared/shell/launch/shell-argument-quoting.ts
function quotePosixShell(value) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

// src/shared/shell/wsl/wsl-shell-exit-marker.ts
function wslShellExitMarkerPrintf(statusExpression) {
  return `printf '\\033]777;orca-shell-exit:%s\\007' ${statusExpression}`;
}
var POSIX_WSL_SHELL_EXIT_FUNCTION = `  __orca_wsl_exit() {
    __orca_wsl_exit_status=$? __orca_wsl_exit_line=$BASH_COMMAND
    if [ "$#" -le 1 ] && [ "\${BASHPID:-}" = "$$" ] && [ -n "$(jobs -p)" ]; then
      unset -f exit 2>/dev/null
      case $(alias exit 2>/dev/null) in *__orca_wsl_exit*) unalias exit ;; esac
      (exit "$__orca_wsl_exit_status")
      exit "$@"
    elif [ "$#" -gt 1 ]; then
      builtin exit "$@"
    else
      [ "$#" -eq 0 ] || __orca_wsl_exit_status=$1
      if [ "\${BASHPID:-}" = "$$" ] &&
        [ "$__orca_wsl_exit_line" = '__orca_wsl_exit_status=$? __orca_wsl_exit_line=$BASH_COMMAND' ]; then
        case $__orca_wsl_exit_status in
          ''|*[!0-9]*) ;;
          *) ${wslShellExitMarkerPrintf('"$__orca_wsl_exit_status"')} ;;
        esac
      fi
      builtin exit "$__orca_wsl_exit_status"
    fi
  }`;

// src/shared/shell/wsl/wsl-login-shell-command.ts
function buildWslExecArgs(distro, shellArgs, options = {}) {
  return [
    ...distro ? ["-d", distro] : [],
    ...options.user ? ["-u", options.user] : [],
    "--exec",
    ...shellArgs
  ];
}
function buildWslLoginShellCommand(command) {
  const quotedCommand = quotePosixShell(command);
  return [
    '_orca_wsl_shell=$(getent passwd "$(id -un)" 2>/dev/null | cut -d: -f7)',
    'if [ -z "$_orca_wsl_shell" ] || [ ! -x "$_orca_wsl_shell" ]; then',
    '  _orca_wsl_shell="${SHELL:-/bin/bash}"',
    "fi",
    'if [ -z "$_orca_wsl_shell" ] || [ ! -x "$_orca_wsl_shell" ]; then',
    "  _orca_wsl_shell=/bin/sh",
    "fi",
    '_orca_wsl_shell_name=$(basename "$_orca_wsl_shell" | tr "[:upper:]" "[:lower:]")',
    'case "$_orca_wsl_shell_name" in',
    `  sh|dash) exec "$_orca_wsl_shell" -lc ${quotedCommand} ;;`,
    `  bash|zsh|ksh|mksh|ash) exec "$_orca_wsl_shell" -ilc ${quotedCommand} ;;`,
    `  *) exec /bin/sh -lc ${quotedCommand} ;;`,
    "esac"
  ].join("\n");
}
function buildWslCapturedLoginShellCommand(command, nonce) {
  const fence = buildPosixStdoutFence(command, "WSL", nonce);
  return { ...fence, command: buildWslLoginShellCommand(fence.command) };
}
var WSL_FISH_SHELL_EXIT_MARKER = `if set -q fish_pid; and not functions -q exit
    function exit
        set -l __orca_status $status
        if test (count $argv) -gt 1
            builtin exit $argv
            return
        end
        set -q argv[1]; and set __orca_status $argv[1]
        set -l __orca_handlers (functions --handlers 2>/dev/null | string replace -rf '^\\S+ (\\S+)$' '$1')
        set -l __orca_in_handler
        for __orca_frame in (status stack-trace | string replace -rf "^in function '([^']*)'.*" '$1')[2..-1]
            contains -- $__orca_frame $__orca_handlers; and set __orca_in_handler 1
        end
        if not status is-command-substitution; and not jobs -q; and not set -q __orca_in_handler[1]
            and string match -qr '^[0-9]+$' -- $__orca_status
            ${wslShellExitMarkerPrintf("$__orca_status")}
        end
        builtin exit $__orca_status
    end
end`;

// src/main/wsl/execution/wsl-exe-process.ts
var import_process_host = __toESM(require_run_process());
var import_windows_system_binary = __toESM(require_windows_system_binary());

// src/shared/concurrency/promise-timeout-fallback.ts
function withTimeout(promise, timeoutMs, fallback) {
  let timeout = null;
  return new Promise((resolve8) => {
    timeout = setTimeout(() => resolve8(fallback), timeoutMs);
    promise.then(
      (value) => resolve8(value),
      () => resolve8(fallback)
    );
  }).finally(() => {
    if (timeout) {
      clearTimeout(timeout);
    }
  });
}
function withTimeoutResult(promise, timeoutMs) {
  return withTimeout(
    promise.then((value) => ({ ok: true, value })),
    timeoutMs,
    { ok: false }
  );
}
function awaitWithinDeadline(promise, deadline, now) {
  const ms = deadline - now();
  if (ms <= 0) {
    void promise.catch(() => void 0);
    return Promise.resolve({ ok: false });
  }
  return withTimeoutResult(promise, ms);
}

// src/main/wsl/execution/wsl-interop-spawn-directory.ts
var import_node_fs2 = require("node:fs");
var import_promises3 = require("node:fs/promises");
var import_node_os = require("node:os");
var cachedSpawnCwd = null;
var pendingSpawnCwdAsync = null;
function systemDirectories() {
  const env = process.env;
  return [env.SystemRoot, env.windir, env.SystemDrive ? `${env.SystemDrive}\\` : void 0, "C:\\"];
}
function candidateDirectories() {
  return [...systemDirectories(), (0, import_node_os.tmpdir)()];
}
function isExistingDirectory(path6) {
  if (!path6) {
    return false;
  }
  try {
    return (0, import_node_fs2.statSync)(path6).isDirectory();
  } catch {
    return false;
  }
}
async function isExistingDirectoryAsync(path6) {
  if (!path6) {
    return false;
  }
  try {
    return (await (0, import_promises3.stat)(path6)).isDirectory();
  } catch {
    return false;
  }
}
function resolveWslInteropSpawnCwd() {
  if (isExistingDirectory(cachedSpawnCwd)) {
    return cachedSpawnCwd;
  }
  for (const candidate of candidateDirectories()) {
    if (isExistingDirectory(candidate)) {
      cachedSpawnCwd = candidate;
      return candidate;
    }
  }
  cachedSpawnCwd = null;
  return void 0;
}
function resolveWslInteropSpawnCwdAsync() {
  if (cachedSpawnCwd && systemDirectories().includes(cachedSpawnCwd)) {
    return Promise.resolve(cachedSpawnCwd);
  }
  pendingSpawnCwdAsync ??= (async () => {
    if (cachedSpawnCwd && await isExistingDirectoryAsync(cachedSpawnCwd)) {
      return cachedSpawnCwd;
    }
    for (const candidate of candidateDirectories()) {
      if (candidate && await isExistingDirectoryAsync(candidate)) {
        cachedSpawnCwd = candidate;
        return candidate;
      }
    }
    cachedSpawnCwd = null;
    return void 0;
  })().finally(() => {
    pendingSpawnCwdAsync = null;
  });
  return pendingSpawnCwdAsync;
}

// src/main/wsl/execution/wsl-exe-process.ts
var WSL_PROBE_TIMEOUT_MS = 5e3;
var LATE_ANSWER_MS = 1e3;
var runList;
async function runWslListProbe(probe, startAllowanceMs) {
  const result = await askWslList(probe, startAllowanceMs);
  const isLate = startAllowanceMs !== void 0 && (result.sinceStartMs ?? 0) > LATE_ANSWER_MS;
  return isLate ? askWslList(probe, startAllowanceMs) : result;
}
async function askWslList(probe, startAllowanceMs) {
  const askedAt = performance.now();
  const result = await (runList ? runList(probe, startAllowanceMs) : (0, import_process_host.runProcess)(probe));
  const maxAgeMs = startAllowanceMs === void 0 ? Infinity : startAllowanceMs + probe.timeoutMs;
  if (result.timedOut || performance.now() - askedAt > maxAgeMs) {
    throw new Error("wsl.exe timed out");
  }
  return result;
}
async function runWslExe(args, env, timeoutMs = WSL_PROBE_TIMEOUT_MS, run = (probe) => (0, import_process_host.runProcess)(probe)) {
  const cwd = await withTimeoutResult(resolveWslInteropSpawnCwdAsync(), timeoutMs);
  if (!cwd.ok) {
    throw new Error("wsl.exe start folder lookup timed out");
  }
  return wslExeStdout(
    await run({
      ...wslExeSpecIn(cwd.value, args, timeoutMs, env),
      timeoutMs,
      captureStdoutAsBytes: true
    })
  );
}
function wslExeSpecIn(cwd, args, timeoutMs, env) {
  return {
    program: (0, import_windows_system_binary.windowsSystem32Binary)("wsl.exe"),
    args,
    env,
    timeoutMs,
    cwd
  };
}
function wslExeFailure(result) {
  if (result.code === 0) {
    return null;
  }
  return result.timedOut ? "wsl.exe timed out" : `wsl.exe exited with ${result.code ?? result.signal}`;
}
function decodeWslExeOutput(bytes) {
  return bytes.includes(0) ? bytes.toString("utf16le") : bytes.toString("utf8");
}
function wslExeStdout(result) {
  const failure = wslExeFailure(result);
  if (failure) {
    throw new Error(failure);
  }
  return result.stdoutBytes ? decodeWslExeOutput(result.stdoutBytes) : result.stdout;
}

// src/main/wsl/filesystem/unc-path-access.ts
function parseWslPath(windowsPath) {
  if (process.platform !== "win32") {
    return null;
  }
  return parseWslUncPath(windowsPath);
}

// src/main/filesystem/blocking-directory-processes.ts
var import_promises4 = require("node:fs/promises");
var import_node_path2 = require("node:path");
var import_process_host3 = __toESM(require_run_process());

// src/shared/process-observation/lsof-nonblocking-args.ts
var LSOF_NONBLOCKING_ARGS = ["-b", "-w"];

// src/shared/process-observation/tables/ps-locale-environment.ts
function psLocaleEnvironment() {
  return process.platform === "darwin" ? { ...process.env, LC_ALL: "en_US.UTF-8" } : void 0;
}

// src/shared/text/surrogate-safe-text-slice.ts
function sliceAtCodeUnitLimit(value, limit) {
  if (limit <= 0) {
    return "";
  }
  if (value.length <= limit) {
    return value;
  }
  const end = isHighSurrogate(value.charCodeAt(limit - 1)) ? limit - 1 : limit;
  return value.slice(0, end);
}
function isHighSurrogate(code) {
  return code >= 55296 && code <= 56319;
}

// src/main/filesystem/blocking-directory-processes.ts
var LINUX_SCAN_BUDGET_MS = 400;
var REALPATH_BUDGET_MS = 150;
var LINUX_MAX_PIDS_TO_SCAN = 2e3;
var LINUX_SCAN_BATCH_SIZE = 64;
var MACOS_LSOF_TIMEOUT_MS = 1e3;
var MACOS_LSOF_MAX_OUTPUT_BYTES = 1024 * 1024;
var MAX_MATCHES_TO_COLLECT = 6;
var MAX_SHOWN_PROCESSES = 3;
var PID_ENTRY_RE = /^[1-9]\d*$/;
var normalizePrefix = (path6) => path6.replace(/\/+$/, "") || null;
var sanitizeName = (raw) => sliceAtCodeUnitLimit(raw.replace(/[\r\n\t\0]+/g, " ").trim(), 64) || "process";
function isCwdInsidePrefixes(rawCwd, prefixes) {
  const normalized = normalizePrefix(rawCwd.replace(/ \(deleted\)$/, ""));
  return Boolean(
    normalized && prefixes.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))
  );
}
function withDeadline(promise, deadline, fallback, signal) {
  const remaining = deadline - Date.now();
  if (remaining <= 0 || signal?.aborted) {
    void promise.catch(() => {
    });
    return Promise.resolve(fallback);
  }
  return new Promise((resolveResult) => {
    let settled = false;
    const done = (value) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolveResult(value);
    };
    const onAbort = () => done(fallback);
    const timer = setTimeout(onAbort, remaining);
    timer.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
    void promise.then(done, onAbort);
  });
}
async function resolveTargetPrefixes(targetPath, deadline, signal) {
  const resolved3 = normalizePrefix((0, import_node_path2.resolve)(targetPath));
  const canonical = await withDeadline(
    (0, import_promises4.realpath)(targetPath).catch(() => null),
    Math.min(deadline, Date.now() + REALPATH_BUDGET_MS),
    null,
    signal
  );
  const normalizedCanonical = canonical ? normalizePrefix(canonical) : null;
  return [...new Set([resolved3, normalizedCanonical].filter((p) => p !== null))];
}
async function readLinuxProcessName(pidEntry) {
  const exe = await (0, import_promises4.readlink)(`/proc/${pidEntry}/exe`).catch(() => null);
  const exeName = exe ? (0, import_node_path2.basename)(exe.replace(/ \(deleted\)$/, "")) : "";
  if (exeName) {
    return sanitizeName(exeName);
  }
  const argv0 = (await (0, import_promises4.readFile)(`/proc/${pidEntry}/cmdline`, "utf8").catch(() => "")).split("\0")[0]?.trim();
  const cmdName = argv0 ? (0, import_node_path2.basename)(argv0) : "";
  return sanitizeName(cmdName || await (0, import_promises4.readFile)(`/proc/${pidEntry}/comm`, "utf8").catch(() => ""));
}
async function inspectLinuxPidCwd(pidEntry, prefixes) {
  const cwd = await (0, import_promises4.readlink)(`/proc/${pidEntry}/cwd`).catch(() => null);
  return cwd && isCwdInsidePrefixes(cwd, prefixes) ? { pid: Number(pidEntry), name: await readLinuxProcessName(pidEntry) } : null;
}
async function findBlockingProcessesLinux(prefixes, deadline, signal) {
  const entries = await withDeadline(
    (0, import_promises4.readdir)("/proc").catch(() => null),
    deadline,
    null,
    signal
  );
  if (!entries || signal?.aborted) {
    return [];
  }
  const selfPid = String(process.pid);
  const pidEntries = entries.filter((entry) => entry !== selfPid && PID_ENTRY_RE.test(entry)).sort((a, b) => Number(b) - Number(a)).slice(0, LINUX_MAX_PIDS_TO_SCAN);
  const matches = [];
  const scanBatch = async (offset) => {
    if (offset >= pidEntries.length || matches.length >= MAX_MATCHES_TO_COLLECT || signal?.aborted || Date.now() >= deadline) {
      return;
    }
    const batch = pidEntries.slice(offset, offset + LINUX_SCAN_BATCH_SIZE);
    const results = await withDeadline(
      Promise.all(batch.map((pid) => inspectLinuxPidCwd(pid, prefixes))),
      deadline,
      null,
      signal
    );
    if (!results) {
      return;
    }
    for (const item of results) {
      if (item && matches.push(item) >= MAX_MATCHES_TO_COLLECT) {
        return;
      }
    }
    await scanBatch(offset + LINUX_SCAN_BATCH_SIZE);
  };
  await scanBatch(0);
  return matches;
}
function parseLsofCwdOutput(stdout, prefixes, selfPid = process.pid) {
  const normalized = prefixes.map(normalizePrefix).filter((p) => p !== null);
  if (!stdout || normalized.length === 0) {
    return [];
  }
  const matches = [];
  const seenPids = /* @__PURE__ */ new Set();
  let currentPid = 0;
  let currentName = "process";
  for (const rawLine of stdout.split(/\r?\n/)) {
    const tag = rawLine[0];
    const value = rawLine.slice(1);
    if (!value) {
      continue;
    }
    if (tag === "p") {
      currentPid = PID_ENTRY_RE.test(value) ? Number(value) : 0;
      currentName = "process";
    } else if (tag === "c") {
      currentName = sanitizeName(value);
    } else if (tag === "n" && currentPid > 0 && currentPid !== selfPid && !seenPids.has(currentPid) && isCwdInsidePrefixes(value, normalized)) {
      seenPids.add(currentPid);
      if (matches.push({ pid: currentPid, name: currentName }) >= MAX_MATCHES_TO_COLLECT) {
        break;
      }
    }
  }
  return matches;
}
async function findBlockingProcessesMac(prefixes, signal) {
  const result = signal?.aborted ? null : await (0, import_process_host3.runProcess)({
    program: "/usr/sbin/lsof",
    args: [...LSOF_NONBLOCKING_ARGS, "+c", "0", "-a", "-d", "cwd", "-F", "pcn"],
    env: psLocaleEnvironment(),
    timeoutMs: MACOS_LSOF_TIMEOUT_MS,
    maxOutputBytes: MACOS_LSOF_MAX_OUTPUT_BYTES,
    signal
  }).catch(() => null);
  return !result || result.timedOut || signal?.aborted || !result.stdout ? [] : parseLsofCwdOutput(result.stdout, prefixes, process.pid);
}
async function findBlockingDirectoryProcesses(targetPath, options = {}) {
  if (options.signal?.aborted || process.platform !== "linux" && process.platform !== "darwin") {
    return [];
  }
  const deadline = Date.now() + (process.platform === "linux" ? LINUX_SCAN_BUDGET_MS : MACOS_LSOF_TIMEOUT_MS);
  const prefixes = await resolveTargetPrefixes(targetPath, deadline, options.signal);
  if (prefixes.length === 0) {
    return [];
  }
  return process.platform === "linux" ? findBlockingProcessesLinux(prefixes, deadline, options.signal) : findBlockingProcessesMac(prefixes, options.signal);
}
function formatBlockingDirectoryProcesses(processes) {
  if (processes.length === 0) {
    return void 0;
  }
  const labels = processes.slice(0, MAX_SHOWN_PROCESSES).map((p) => `${p.name} (pid ${p.pid})`);
  const extra = processes.length - labels.length;
  return extra > 0 ? `${labels.join(", ")}, and ${extra} more` : labels.join(", ");
}

// src/main/filesystem/host-tree-removal-failure.ts
var PROCESS_INSPECTION_ERROR_CODES = /* @__PURE__ */ new Set(["ENOTEMPTY", "EBUSY", "EPERM"]);
function describeRemovalFailure(error, blockingProcesses) {
  const code = error instanceof Error && "code" in error ? error.code : void 0;
  const path6 = error instanceof Error && "path" in error ? error.path : void 0;
  if (path6 === void 0 || code !== "EBUSY" && code !== "EPERM" && code !== "EACCES") {
    return error;
  }
  const file = stripWin32LongPathPrefix(String(path6));
  const syscall = error instanceof Error && "syscall" in error ? error.syscall : void 0;
  return Object.assign(
    new Error(removalFailureMessage(code, file, syscall, blockingProcesses), { cause: error }),
    {
      code,
      path: file
    }
  );
}
async function describeRemovalFailureWithProcesses(error, targetPath, signal) {
  const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : void 0;
  if (!code || !PROCESS_INSPECTION_ERROR_CODES.has(code)) {
    return describeRemovalFailure(error);
  }
  const processes = await findBlockingDirectoryProcesses(targetPath, { signal });
  const formatted = formatBlockingDirectoryProcesses(processes);
  if (code === "ENOTEMPTY") {
    if (!formatted || !(error instanceof Error)) {
      return error;
    }
    const errorPath = "path" in error ? error.path : void 0;
    return Object.assign(
      new Error(`${error.message}. Processes still running in this folder: ${formatted}.`, {
        cause: error
      }),
      {
        code,
        ...errorPath !== void 0 ? { path: errorPath } : {}
      }
    );
  }
  return describeRemovalFailure(error, formatted);
}
async function handleCheckoutRemovalFailure(root, targetPath, error, markerlessRmdir, verifyRoot, signal, identifyBlockingProcesses = true) {
  if (markerlessRmdir && getErrorCode(error) === "ENOTEMPTY") {
    const hasMarker = await lstat((0, import_node_path3.join)(root, ".git")).then(
      () => true,
      (statError) => {
        const statCode = getErrorCode(statError);
        if (statCode === "ENOENT" || statCode === "ENOTDIR") {
          return false;
        }
        throw statError;
      }
    );
    if (hasMarker) {
      throw differentCheckoutAtPathError(targetPath);
    }
    if (!await verifyRoot()) {
      return;
    }
    throw identifyBlockingProcesses ? await describeNonEmptyLeftoverFailure(targetPath, error, signal) : buildNonEmptyLeftoverError(targetPath, error);
  }
  throw identifyBlockingProcesses ? await describeRemovalFailureWithProcesses(error, targetPath, signal) : describeRemovalFailure(error);
}
async function describeNonEmptyLeftoverFailure(targetPath, cause, signal) {
  return buildNonEmptyLeftoverError(
    targetPath,
    cause,
    formatBlockingDirectoryProcesses(await findBlockingDirectoryProcesses(targetPath, { signal }))
  );
}
function buildNonEmptyLeftoverError(targetPath, cause, blockingProcesses) {
  const message = blockingProcesses ? `${targetPath} is no longer a Git worktree and files remain. Processes still running in this folder: ${blockingProcesses}. Stop them or remove the remaining folder yourself, then retry deletion to finish cleanup.` : `${targetPath} is no longer a Git worktree and files remain (another process may still be writing to it). Stop any process using this folder or remove the remaining folder yourself, then retry deletion to finish cleanup.`;
  return Object.assign(new Error(message, { cause }), { code: "ENOTEMPTY", path: targetPath });
}
function removalFailureMessage(code, file, syscall, blockingProcesses) {
  const processSentence = blockingProcesses ? ` Processes still running in this folder: ${blockingProcesses}.` : "";
  if (code === "EBUSY") {
    return `${file} is open in another program.${processSentence} Close that program and delete again.`;
  }
  if (process.platform === "win32") {
    return `${file} could not be deleted; it may be read-only or open in another program.${processSentence} Close any program using it and delete again.`;
  }
  if (code === "EPERM") {
    return `${file} could not be deleted; it may be locked or owned by another user.${processSentence} Unlock it or change its owner, then delete again.`;
  }
  const folder = blockingFolder(file, syscall);
  if (folder === void 0) {
    return `${file} could not be deleted: permission denied. Check the owner and permissions of it and its folders, then delete again.`;
  }
  return `${file} could not be deleted: you do not have permission to change ${folder} (it may be owned by another user). Change its owner or permissions, then delete again.`;
}
function blockingFolder(file, syscall) {
  if (syscall === "scandir") {
    return file;
  }
  if (syscall === "unlink" || syscall === "rmdir" || syscall === "lstat") {
    return (0, import_node_path3.dirname)(file);
  }
  return void 0;
}

// src/main/filesystem/host-tree-removal.ts
function toHostFilesystemPath(targetPath) {
  return process.platform === "win32" && isWindowsAbsolutePathLike(targetPath) && !isWslUncPath(targetPath) ? import_node_path4.win32.toNamespacedPath(targetPath) : targetPath;
}
var toHostRemovalPath = toHostFilesystemPath;
async function deleteHostChildren(root, names) {
  const results = await Promise.allSettled(
    names.map((name) => rm((0, import_node_path4.join)(root, name), { recursive: true, force: true }))
  );
  const failures2 = results.filter((result) => result.status === "rejected");
  const failure = failures2.find(({ reason }) => !["EBUSY", "EPERM", "ENOTEMPTY"].includes(reason?.code)) ?? failures2[0];
  if (failure) {
    throw failure.reason;
  }
}
function orNullIfMissing(promise) {
  return promise.catch((error) => {
    const code = getErrorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    throw error;
  });
}
async function inspectHostDirectoryRoot(root, targetPath, expected) {
  const entry = await orNullIfMissing(lstatBigInt(root));
  if (!entry) {
    return null;
  }
  if (!entry.isDirectory() || typeof entry.isSymbolicLink === "function" && entry.isSymbolicLink()) {
    throw new Error(`Refusing to delete unregistered worktree path: ${targetPath}`);
  }
  const expectedKey = typeof expected === "string" ? expected : expected?.ino !== void 0 ? `${expected.dev}:${expected.ino}` : void 0;
  if (expectedKey && entry.ino !== void 0 && `${entry.dev}:${entry.ino}` !== expectedKey) {
    throw differentCheckoutAtPathError(targetPath);
  }
  return entry;
}
var HalfDeletedCheckout = class extends Error {
  constructor(reason) {
    super("The checkout was only partly deleted");
    this.reason = reason;
  }
  reason;
};
async function removeHostCheckout(targetPath, authorize, signal, verifyBeforeChildDelete, expectedRoot, stopAfterHalfDelete) {
  const root = toHostRemovalPath(targetPath);
  let initialRoot = expectedRoot;
  let markerGone = false;
  try {
    await removeTree(root, {
      signal,
      rm: async () => {
        if (markerGone) {
          await authorize(false);
        } else {
          await assertNothingHeldOnWindows(root);
          markerGone = !await authorize(true);
          if (!markerGone) {
            const currentRoot = await inspectHostDirectoryRoot(root, targetPath, initialRoot);
            if (!currentRoot) {
              return;
            }
            initialRoot ??= currentRoot;
            const names = await namesExceptCheckoutMarker(root);
            if (!await inspectHostDirectoryRoot(root, targetPath, initialRoot)) {
              return;
            }
            if (verifyBeforeChildDelete) {
              markerGone = !await verifyBeforeChildDelete();
            }
            if (!markerGone) {
              try {
                await deleteHostChildren(root, names);
                markerGone = !await authorize(false);
                if (!markerGone) {
                  if (!await inspectHostDirectoryRoot(root, targetPath, initialRoot)) {
                    return;
                  }
                  await unlink((0, import_node_path4.join)(root, ".git")).catch((error) => {
                    if (getErrorCode(error) !== "ENOENT") {
                      throw error;
                    }
                  });
                  markerGone = true;
                }
              } catch (error) {
                throw await stopAfterHalfDelete?.() ? new HalfDeletedCheckout(error) : error;
              }
            }
          }
        }
        initialRoot = await inspectHostDirectoryRoot(root, targetPath, initialRoot) ?? void 0;
        if (!initialRoot) {
          return;
        }
        await removeHostEmptyDirectory(root);
      }
    });
  } catch (error) {
    const verifyRoot = async () => !initialRoot || Boolean(await inspectHostDirectoryRoot(root, targetPath, initialRoot));
    const reason = error instanceof HalfDeletedCheckout ? error.reason : error;
    await handleCheckoutRemovalFailure(root, targetPath, reason, markerGone, verifyRoot, signal);
  }
}
async function namesExceptCheckoutMarker(root) {
  const names = await readdir(root);
  if (names.includes(".git")) {
    return names.filter((name) => name !== ".git");
  }
  const marker = await lstatBigInt((0, import_node_path4.join)(root, ".git")).catch(() => null);
  const kept = [];
  for (const name of names) {
    if (name.toLowerCase() === ".git" && marker) {
      const entry = await lstatBigInt((0, import_node_path4.join)(root, name)).catch(() => null);
      if (entry && entry.ino === marker.ino && entry.dev === marker.dev) {
        continue;
      }
    }
    kept.push(name);
  }
  return kept;
}
async function removeHostEmptyDirectory(targetPath) {
  const root = toHostRemovalPath(targetPath);
  try {
    await rmdir(root);
  } catch (error) {
    if (getErrorCode(error) === "ENOENT" && await orNullIfMissing(lstat(root)) === null) {
      return;
    }
    throw error;
  }
}

// src/main/workspaces/removal/worktree-removal-home-guard.ts
var import_node_os2 = require("node:os");
var import_node_path5 = require("node:path");
var CLIENT_REMOVAL_HOME = { kind: "client" };
function isRemovalHomeAuthorityResolved(home) {
  return home.kind === "client" || !!home.homePath;
}
function getPathOps(...paths) {
  return paths.some(isWindowsAbsolutePathLike) ? import_node_path5.win32 : import_node_path5.posix;
}
function containsPath(parentPath, childPath, pathOps) {
  const relativePath = pathOps.relative(parentPath, childPath);
  return relativePath === "" || !!relativePath && relativePath !== ".." && !relativePath.startsWith(`..${pathOps.sep}`) && !pathOps.isAbsolute(relativePath);
}
function isHomeDirectoryRemovalPath(worktreePath, pathOps, home) {
  if (isHomeUnderPathOps(worktreePath, pathOps, home)) {
    return true;
  }
  const ownPathOps = getPathOps(worktreePath);
  return ownPathOps !== pathOps && isHomeUnderPathOps(worktreePath, ownPathOps, home);
}
function isHomeUnderPathOps(worktreePath, pathOps, home) {
  const resolvedWorktreePath = pathOps.resolve(worktreePath);
  const homePath = resolveGuardHomePath(home, pathOps);
  if (!!homePath && containsPath(resolvedWorktreePath, pathOps.resolve(homePath), pathOps)) {
    return true;
  }
  return isLikelyPosixHomeDirectory(resolvedWorktreePath, pathOps) || isLikelyWindowsUserProfileDirectory(resolvedWorktreePath, pathOps) || isLikelyWslDistroHomeDirectory(resolvedWorktreePath, pathOps);
}
function resolveGuardHomePath(home, pathOps) {
  if (home.kind === "executionHost") {
    return home.homePath && getPathOps(home.homePath) === pathOps ? home.homePath : null;
  }
  const clientPathOps = process.platform === "win32" ? import_node_path5.win32 : import_node_path5.posix;
  return pathOps === clientPathOps ? (0, import_node_os2.homedir)() : null;
}
function isLikelyPosixHomeDirectory(resolvedWorktreePath, pathOps) {
  return pathOps === import_node_path5.posix && isPosixHomeRoot(resolvedWorktreePath);
}
function isPosixHomeRoot(linuxPath) {
  return linuxPath === "/home" || linuxPath === "/root" || linuxPath === "/Users" || /^\/home\/[^/]+$/.test(linuxPath) || /^\/Users\/[^/]+$/.test(linuxPath);
}
function isLikelyWindowsUserProfileDirectory(resolvedWorktreePath, pathOps) {
  if (pathOps !== import_node_path5.win32 || isWslUncRemovalPath(resolvedWorktreePath)) {
    return false;
  }
  const parsed = import_node_path5.win32.parse(resolvedWorktreePath);
  if (!parsed.root) {
    return false;
  }
  const usersRoot = import_node_path5.win32.join(parsed.root, "Users");
  return equalsWindowsPath(resolvedWorktreePath, usersRoot) || equalsWindowsPath(parsed.dir, usersRoot) && parsed.base.length > 0;
}
function isLikelyWslDistroHomeDirectory(resolvedWorktreePath, pathOps) {
  if (pathOps !== import_node_path5.win32) {
    return false;
  }
  const wsl = parseWslUncPath(resolvedWorktreePath);
  if (!wsl) {
    return false;
  }
  const linuxPath = trimTrailingSlash(wsl.linuxPath);
  const drivePath = toWindowsWslDrivePath(linuxPath);
  if (drivePath) {
    const resolvedDrivePath = import_node_path5.win32.resolve(drivePath);
    return import_node_path5.win32.parse(resolvedDrivePath).root === resolvedDrivePath || isLikelyWindowsUserProfileDirectory(resolvedDrivePath, import_node_path5.win32);
  }
  return wsl.linuxPath === "/" || linuxPath === "/mnt" || isPosixHomeRoot(linuxPath);
}
function isWslUncRemovalPath(resolvedWorktreePath) {
  return parseWslUncPath(resolvedWorktreePath) !== null;
}
function trimTrailingSlash(linuxPath) {
  return linuxPath.length > 1 ? linuxPath.replace(/\/+$/, "") : linuxPath;
}
function equalsWindowsPath(left, right) {
  return left.toLowerCase() === right.toLowerCase();
}

// src/main/workspaces/removal/worktree-removal-gitdir-identity.ts
var import_promises10 = require("node:fs/promises");
var import_node_path11 = require("node:path");

// src/main/workspaces/removal/local-worktree-filesystem.ts
var import_process_host6 = __toESM(require_run_process());
var import_windows_system_binary2 = __toESM(require_windows_system_binary());

// src/main/workspaces/removal/wsl-worktree-marker-script.ts
var WSL_MARKER_LINE_BYTES = 8192;
function readMarkerLine(file) {
  const bytes = `LC_ALL=C od -An -v -tu1 -N ${MAX_GITFILE_BYTES} -- ${file}`;
  const firstLine = [
    '$1 == "ok" { ok=1; next }',
    "{ for (i=1; i<=NF; i++) {",
    "if ($i==10) { ok=1; exit }",
    "if ($i==0 || (++n>limit && $i!=13)) { bad=ok=1; exit }",
    'if (n<=limit) line=line sprintf("%c",$i)',
    "} }",
    'END { if (!ok) exit 4; if (!bad) printf "%s",line }'
  ].join(" ");
  return `orca_line=$({ ${bytes} && echo ok; } | LC_ALL=C awk -v limit=${WSL_MARKER_LINE_BYTES} '${firstLine}')`;
}
var PARSE_ORCA_GITDIR_LINE = [
  readMarkerLine("./.git"),
  // Shell patterns stall on long runs of padding.
  `case "$orca_line" in [Gg][Ii][Tt][Dd][Ii][Rr]:*) orca_gitdir=$(printf '%s\\n' "\${orca_line#*:}" | LC_ALL=C sed 's/^[[:space:]]*//;s/\\([^[:space:]]\\)[[:space:]]*$/\\1/') ;; *) orca_gitdir="" ;; esac`
].join(" && ");
var CHECK_MARKER_UNCHANGED = '[ "$(LC_ALL=C stat -c "%F#%d:%i#%z#%s" -- ./.git)" = "$orca_seen" ] || exit 4;';
var VERIFY_MARKER_BATCH_AND_RM = quotePosixShell(
  [
    "orca_t=$1; orca_rm=$2; orca_mid=$3; orca_sgd=$4; shift 4;",
    `[ "$(LC_ALL=C stat -c '%F#%d:%i' -- "$orca_t" 2>/dev/null)" = "$orca_rm" ] || exit 4;`,
    `[ "$(LC_ALL=C stat -c '%F#%d:%i' -- . 2>/dev/null)" = "$orca_rm" ] || exit 4;`,
    "if orca_m=$(LC_ALL=C stat -c '%F#%d:%i#%z#%s' -- ./.git 2>&1); then",
    `case "$orca_m" in 'regular file#'*|'regular empty file#'*) ;; *) exit 4 ;; esac;`,
    `[ "\${orca_m##*#}" -le ${MAX_GITFILE_BYTES} ] || exit 4;`,
    "orca_seen=$orca_m; orca_m=${orca_m%#*#*};",
    '[ "${orca_m#*#}" = "$orca_mid" ] || exit 4;',
    `${PARSE_ORCA_GITDIR_LINE} || exit 4;`,
    '[ "$orca_gitdir" = "$orca_sgd" ] || exit 4;',
    CHECK_MARKER_UNCHANGED,
    'LC_ALL=C exec rm -rf -- "$@";',
    `else case "$orca_m" in *': No such file or directory'|*': Not a directory') exit 0 ;; *) printf '%s\\n' "$orca_m" >&2; exit 1 ;; esac; fi`
  ].join(" ")
);
var VERIFY_MARKERLESS_BATCH_AND_RM = quotePosixShell(
  [
    "orca_t=$1; orca_rm=$2; shift 2;",
    `[ "$(LC_ALL=C stat -c '%F#%d:%i' -- "$orca_t" 2>/dev/null)" = "$orca_rm" ] || exit 4;`,
    `[ "$(LC_ALL=C stat -c '%F#%d:%i' -- . 2>/dev/null)" = "$orca_rm" ] || exit 4;`,
    "if LC_ALL=C stat -c '%F' -- ./.git >/dev/null 2>&1; then exit 4; fi;",
    'LC_ALL=C exec rm -rf -- "$@"'
  ].join(" ")
);
var VERIFY_ADMIN_BACKLINK = [
  'orca_file="$orca_admin/gitdir" &&',
  '[ -f "$orca_file" ] && [ ! -L "$orca_file" ] && [ "$(stat -c "%s" -- "$orca_file")" -le 4096 ] &&',
  'orca_back=$(head -n 1 -- "$orca_file") &&',
  'case "$orca_back" in /*) ;; *) orca_back="$orca_admin/$orca_back" ;; esac &&',
  '[ "${orca_back##*/}" = .git ] &&',
  '[ "${orca_git%/*}" -ef "${orca_back%/*}" ] &&'
];
var wslArchiveSymlinkMarker = [
  "'symbolic link#'*)",
  'orca_admin=$(CDPATH= cd -P -- "$orca_git" && pwd -P) &&',
  'orca_id=$(stat -c "%d:%i" -- "$orca_admin") &&',
  ...VERIFY_ADMIN_BACKLINK,
  '[ "$(LC_ALL=C stat -c "%F#%d:%i#%i#%z#%s" -- "$orca_git")" = "$orca_meta" ] &&',
  '[ "$(stat -Lc "%d:%i" -- "$orca_git")" = "$orca_id" ] &&',
  'printf "file:symlink:%s\\ngitdir: %s\\n" "$orca_id" "$orca_admin" || printf "other\\n" ;;'
].join(" ");
function parseWslCheckoutMarkerOutput(stdout) {
  const newline = stdout.indexOf("\n");
  const header = (newline === -1 ? stdout : stdout.slice(0, newline)).replace(/\r$/, "");
  if (header === "absent") {
    return { kind: "absent" };
  }
  if (!header.startsWith("file:")) {
    return { kind: "other" };
  }
  const ino = header.slice("file:".length).trim();
  const rest = newline === -1 ? "" : stdout.slice(newline + 1);
  const gitdir = parseGitdirMarkerPayload(rest);
  return ino && gitdir ? { kind: "file", identity: `${gitdir}#${ino}` } : { kind: "other" };
}
function wslCheckoutMarkerReadBody(recognizeAnnexLink = false) {
  return [
    `orca_meta=$(LC_ALL=C stat -c '%F#%d:%i#%i#%z#%s' -- "$orca_git") &&`,
    'case "$orca_meta" in',
    ...recognizeAnnexLink ? [wslArchiveSymlinkMarker] : [],
    "'regular file#'*|'regular empty file#'*)",
    `if [ "\${orca_meta##*#}" -gt ${MAX_GITFILE_BYTES} ]; then printf 'other\\n'; else`,
    "orca_rest=${orca_meta#*#};",
    "orca_rest=${orca_rest%#*#*};",
    "orca_ino=${orca_rest#*#};",
    `${readMarkerLine('"$orca_git"')} &&`,
    `orca_after=$(LC_ALL=C stat -c '%F#%d:%i#%i#%z#%s' -- "$orca_git" || exit 4) &&`,
    `if [ "$orca_after" = "$orca_meta" ]; then printf 'file:%s\\n%s\\n' "$orca_ino" "$orca_line"; else printf 'other\\n'; fi; fi ;;`,
    "*) printf 'other\\n' ;;",
    "esac"
  ].join(" ");
}

// src/shared/shell/wsl/wsl-env.ts
function addWslEnvKeys(env, keys) {
  let existing = env.WSLENV;
  for (const key2 of Object.keys(env)) {
    if (key2 === "WSLENV" || key2.toUpperCase() !== "WSLENV") {
      continue;
    }
    const value = env[key2];
    delete env[key2];
    if (value !== void 0) {
      existing = existing === void 0 ? value : `${existing}:${value}`;
    }
  }
  const tokens = (existing ?? process.env.WSLENV ?? "").split(":").filter(Boolean);
  const names = new Set(tokens.map((token) => token.split("/")[0]));
  for (const key2 of keys) {
    const name = key2.split("/")[0];
    if (!names.has(name)) {
      tokens.push(key2);
      names.add(name);
    }
  }
  env.WSLENV = tokens.join(":");
}

// src/shared/shell/launch/windows-command-line-budget.ts
var MAX_COMMAND_LINE_CHARS = 3e4;
function commandLineLength(args) {
  let total = 0;
  for (const arg of args) {
    total += arg.length + 3 + countEscapes(arg);
  }
  return total;
}
var DENSE_ESCAPE_RATIO = 4;
var DENSE_ESCAPE_GRACE = 256;
function countEscapes(arg) {
  let count = 0;
  let scanFrom = 0;
  let quote = arg.indexOf('"');
  let slash = arg.indexOf("\\");
  while (quote !== -1 || slash !== -1) {
    const at = slash === -1 || quote !== -1 && quote < slash ? quote : slash;
    if (at === quote) {
      quote = arg.indexOf('"', at + 1);
    } else {
      slash = arg.indexOf("\\", at + 1);
    }
    count += 1;
    scanFrom = at + 1;
    if (count * DENSE_ESCAPE_RATIO > at + DENSE_ESCAPE_GRACE) {
      break;
    }
  }
  if (quote === -1 && slash === -1) {
    return count;
  }
  for (let index = scanFrom; index < arg.length; index += 1) {
    const code = arg.charCodeAt(index);
    if (code === 34 || code === 92) {
      count += 1;
    }
  }
  return count;
}

// src/main/wsl/execution/wsl-runner.ts
var import_process_host5 = __toESM(require_run_process());

// src/main/wsl/execution/wsl-guest-environment.ts
var import_process_host4 = __toESM(require_run_process());

// src/shared/network/network-proxy.ts
var PROXY_ENV_KEYS = [
  "HTTPS_PROXY",
  "https_proxy",
  "ALL_PROXY",
  "all_proxy",
  "HTTP_PROXY",
  "http_proxy"
];
var NO_PROXY_ENV_KEYS = ["NO_PROXY", "no_proxy"];
var PROXY_ENVIRONMENT_KEYS = [...PROXY_ENV_KEYS, ...NO_PROXY_ENV_KEYS];

// src/main/wsl/execution/wsl-guest-environment.ts
var MAX_GUEST_PROXY_VALUE_LENGTH = 4096;
var GUEST_PROXY_PRINTF_FORMAT = PROXY_ENVIRONMENT_KEYS.map(() => "%s").join("\\0");
var GUEST_PROXY_PRINTF_ARGS = PROXY_ENVIRONMENT_KEYS.map((key2) => `"\${${key2}:-}"`).join(" ");
var WSL_GUEST_PROXY_PROBE_SCRIPT = `printf '${GUEST_PROXY_PRINTF_FORMAT}' ${GUEST_PROXY_PRINTF_ARGS}`;
var PROBE_TIMEOUT_MS = 1e4;
var PROBE_MAX_OUTPUT_BYTES = 64 * 1024;
var TRANSIENT_RETRY_MS = 5e3;
var REJECTED_RETRY_MS = 10 * 6e4;
var inFlight = /* @__PURE__ */ new Map();
var resolved2 = /* @__PURE__ */ new Map();
var retryAfter = /* @__PURE__ */ new Map();
var probedWithBudget = /* @__PURE__ */ new Map();
var hasCompleteStdoutFence = (stdout, begin, end) => {
  const index = stdout.lastIndexOf(begin);
  return index !== -1 && stdout.includes(end, index + begin.length);
};
function parseWslGuestProxyFields(fields) {
  if (fields.length !== PROXY_ENVIRONMENT_KEYS.length) {
    return null;
  }
  const result = {};
  for (const [index, key2] of PROXY_ENVIRONMENT_KEYS.entries()) {
    const raw = fields[index] ?? "";
    if (raw.length > MAX_GUEST_PROXY_VALUE_LENGTH || /[\n\r]/.test(raw)) {
      return null;
    }
    if (raw.trim()) {
      result[key2] = raw.trim();
    }
  }
  return result;
}
function parseProbePayload(payload, complete, probedAt) {
  if (payload === null) {
    return null;
  }
  const [path6 = "", home = "", envBinary = "", ...proxyValues] = payload.split("\0");
  const isCleanAbsolute = (value) => value.startsWith("/") && !value.includes("\n") && !value.includes("\r");
  if (!path6.includes("/") || path6.length > 32768 || /[\n\r]/.test(path6)) {
    return null;
  }
  if (!isCleanAbsolute(home) || !isCleanAbsolute(envBinary)) {
    return null;
  }
  const proxyEnv = complete ? parseWslGuestProxyFields(proxyValues) : null;
  return proxyEnv === null ? { path: path6, home, envBinary } : {
    path: path6,
    home,
    envBinary,
    ...Object.keys(proxyEnv).length ? { proxyEnv } : {},
    proxyProbedAt: probedAt
  };
}
async function probeGuestEnvironment(distro, budgetMs, launch) {
  const script = [
    "_orca_env=$(command -v env 2>/dev/null || true)",
    'case "$_orca_env" in /*) [ -x "$_orca_env" ] || exit 127 ;; *) exit 127 ;; esac',
    `printf '%s\\0%s\\0%s\\0${GUEST_PROXY_PRINTF_FORMAT}' "$PATH" "$HOME" "$_orca_env" ${GUEST_PROXY_PRINTF_ARGS}`
  ].join("\n");
  const captured = buildWslCapturedLoginShellCommand(script);
  const result = await (0, import_process_host4.runProcess)({
    program: launch.program,
    args: buildWslExecArgs(distro, ["sh", "-c", captured.command]),
    // This path spawns wsl.exe directly; request UTF-8 or its UTF-16 errors corrupt the NUL-delimited payload (#9010).
    env: { ...process.env, WSL_UTF8: "1" },
    cwd: launch.cwd,
    timeoutMs: Math.min(PROBE_TIMEOUT_MS, budgetMs),
    maxOutputBytes: PROBE_MAX_OUTPUT_BYTES,
    // Root-only kill leaves wsl.exe's Windows-side children (conhost) behind on a wedged distro.
    terminationBarrier: true
  });
  if (result.timedOut) {
    return { kind: "transient" };
  }
  if (result.code !== 0) {
    return result.code === 127 ? { kind: "rejected" } : { kind: "transient" };
  }
  const complete = !result.outputTruncated && hasCompleteStdoutFence(result.stdout, captured.beginMarker, captured.endMarker);
  const environment = parseProbePayload(captured.readStdout(result.stdout), complete, Date.now());
  return environment ? { kind: "resolved", environment } : { kind: "transient" };
}
function cacheKey(distro) {
  return distro ?? "";
}
function getWslGuestEnvironment(distro, budgetMs, launch) {
  const key2 = cacheKey(distro);
  const cached2 = resolved2.get(key2);
  if (cached2) {
    return Promise.resolve(cached2);
  }
  const retry = retryAfter.get(key2);
  if (retry !== void 0 && Date.now() >= retry) {
    inFlight.delete(key2);
    retryAfter.delete(key2);
    probedWithBudget.delete(key2);
  }
  const failedBudget = probedWithBudget.get(key2);
  if (failedBudget !== void 0 && budgetMs > failedBudget * 1.5) {
    inFlight.delete(key2);
    retryAfter.delete(key2);
    probedWithBudget.delete(key2);
  }
  const cooldown = retryAfter.get(key2);
  if (cooldown !== void 0 && Date.now() < cooldown && !inFlight.has(key2)) {
    return Promise.resolve(resolved2.get(key2) ?? null);
  }
  const existing = inFlight.get(key2);
  if (existing) {
    let timer;
    return Promise.race([
      existing,
      new Promise((resolve8) => {
        timer = setTimeout(() => resolve8(null), budgetMs);
        timer.unref?.();
      })
    ]).finally(() => clearTimeout(timer));
  }
  const probe = probeGuestEnvironment(distro, budgetMs, launch).catch(() => ({ kind: "transient" })).then((outcome) => {
    if (inFlight.get(key2) !== probe) {
      return outcome.kind === "resolved" ? outcome.environment : null;
    }
    if (outcome.kind === "resolved") {
      resolved2.set(key2, outcome.environment);
      retryAfter.delete(key2);
      probedWithBudget.delete(key2);
      return outcome.environment;
    }
    retryAfter.set(
      key2,
      Date.now() + (outcome.kind === "transient" ? TRANSIENT_RETRY_MS : REJECTED_RETRY_MS)
    );
    probedWithBudget.set(key2, budgetMs);
    return null;
  }).finally(() => {
    if (inFlight.get(key2) === probe) {
      inFlight.delete(key2);
    }
  });
  inFlight.set(key2, probe);
  return probe;
}
function peekWslGuestEnvironment(distro) {
  return resolved2.get(cacheKey(distro));
}

// src/main/wsl/execution/wsl-executable-path.ts
var import_node_fs3 = require("node:fs");
var import_promises5 = require("node:fs/promises");
var import_node_path6 = require("node:path");
var cached;
var pendingAsync = null;
function resolveWslExecutablePath() {
  if (cached !== void 0) {
    return cached;
  }
  const systemRoot = process.env.SystemRoot || "C:\\Windows";
  const absolute = import_node_path6.win32.join(systemRoot, "System32", "wsl.exe");
  cached = (0, import_node_fs3.existsSync)(absolute) ? absolute : "wsl.exe";
  return cached;
}
function resolveWslExecutablePathAsync() {
  if (cached !== void 0) {
    return Promise.resolve(cached);
  }
  pendingAsync ??= (async () => {
    const systemRoot = process.env.SystemRoot || "C:\\Windows";
    const absolute = import_node_path6.win32.join(systemRoot, "System32", "wsl.exe");
    try {
      await (0, import_promises5.access)(absolute);
      cached = absolute;
    } catch {
      cached = "wsl.exe";
    }
    return cached;
  })().finally(() => {
    pendingAsync = null;
  });
  return pendingAsync;
}

// src/main/wsl/discovery/wsl-distro-launch-signal.ts
var listeners = /* @__PURE__ */ new Set();
function signalWslDistroLaunched(distro) {
  if (!distro?.trim()) {
    return;
  }
  for (const listener of listeners) {
    listener(distro);
  }
}
function onWslDistroLaunchSignal(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// src/main/wsl/execution/wsl-runner.ts
var DEFAULT_WSL_TIMEOUT_MS = 3e4;
function assertGuestPath(cwd) {
  if (!cwd.startsWith("/")) {
    throw new Error(`WSL cwd must be a guest path, received ${cwd}`);
  }
}
function assertNotShellString(program) {
  if (/[;&|<>$`\n\r]/.test(program) || /^\S+\s+-/.test(program)) {
    throw new Error(`WSL program must be a single binary, received ${program}`);
  }
  if (program.includes("=")) {
    throw new Error(`WSL program must not look like an assignment, received ${program}`);
  }
}
function buildHostEnv(env) {
  const merged = { ...process.env };
  let hasWslEnvOverride = false;
  if (process.platform === "win32") {
    const overridden = new Set([...Object.keys(env ?? {}), "WSL_UTF8"].map((k) => k.toUpperCase()));
    hasWslEnvOverride = overridden.has("WSLENV");
    for (const key2 of Object.keys(merged)) {
      const upper = key2.toUpperCase();
      if (overridden.has(upper)) {
        delete merged[key2];
      } else if (key2 !== "WSLENV" && upper === "WSLENV") {
        merged.WSLENV ??= merged[key2];
        delete merged[key2];
      }
    }
    const seenUpper = /* @__PURE__ */ new Set(["WSL_UTF8"]);
    for (const [key2, value] of Object.entries(env ?? {})) {
      const upper = key2.toUpperCase();
      if (upper === "WSLENV" || !seenUpper.has(upper)) {
        merged[key2] = value;
        seenUpper.add(upper);
      }
    }
    merged.WSL_UTF8 = "1";
  } else {
    Object.assign(merged, env, { WSL_UTF8: "1" });
  }
  const crossable = Object.keys(env ?? {}).filter(
    (key2) => !["PATH", "HOME", "TMP", "TEMP", "WSLENV", "WSL_UTF8"].includes(key2.toUpperCase())
  );
  if (crossable.length > 0 || hasWslEnvOverride) {
    addWslEnvKeys(merged, crossable);
  }
  return merged;
}
function withGuestCwd(cwd, argv) {
  if (!cwd) {
    return [...argv];
  }
  assertGuestPath(cwd);
  if (argv.length === 0) {
    throw new Error("WSL invocation has no command to run");
  }
  return ["sh", "-c", 'cd "$1" || exit 1; shift; exec "$@"', "orca-wsl", cwd, ...argv];
}
function guestCommandArgv(spec, delivery) {
  if (spec.script === void 0) {
    return [spec.program, ...spec.args ?? []];
  }
  const shell = spec.shell ?? "sh";
  return delivery === "stdin" ? [shell, "-s", "--", ...spec.args ?? []] : [shell, "-c", spec.script, "--", ...spec.args ?? []];
}
function buildGuestArgv(environment, spec, delivery) {
  const command = guestCommandArgv(spec, delivery);
  const argv = environment ? [environment.envBinary, `PATH=${environment.path}`, `HOME=${environment.home}`, ...command] : command;
  return withGuestCwd(spec.cwd, argv);
}
async function raceWithAbort(promise, signal) {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return null;
  }
  let onAbort;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve8) => {
        onAbort = () => resolve8(null);
        signal.addEventListener("abort", onAbort, { once: true });
      })
    ]);
  } finally {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}
function notStartedResult(environmentResolved, timedOut = false) {
  return {
    environmentResolved,
    code: null,
    stdout: "",
    stderr: "",
    timedOut,
    outputTruncated: false
  };
}
async function runWslProcess(spec) {
  if (spec.program !== void 0) {
    assertNotShellString(spec.program);
  }
  if (spec.cwd) {
    assertGuestPath(spec.cwd);
  }
  const wantsEnvironment = spec.loginPath === "preferred";
  if (spec.signal?.aborted) {
    return notStartedResult(!wantsEnvironment);
  }
  const deadline = Date.now() + (spec.timeoutMs ?? DEFAULT_WSL_TIMEOUT_MS);
  const isTooLate = () => Date.now() >= deadline;
  const lookups = await raceWithAbort(
    awaitWithinDeadline(
      Promise.all([resolveWslExecutablePathAsync(), resolveWslInteropSpawnCwdAsync()]),
      deadline,
      Date.now
    ),
    spec.signal
  );
  if (spec.signal?.aborted || !lookups?.ok) {
    return notStartedResult(!wantsEnvironment, !spec.signal?.aborted);
  }
  const [program, hostCwd] = lookups.value;
  const mayProbe = !wantsEnvironment || !spec.canStart || peekWslGuestEnvironment(spec.distro) !== void 0 || await spec.canStart();
  if (spec.signal?.aborted || !mayProbe || isTooLate()) {
    return notStartedResult(!wantsEnvironment, !spec.signal?.aborted && isTooLate());
  }
  const remainingForProbe = deadline - Date.now();
  const probeBudgetMs = Math.max(1, Math.min(4e3, Math.floor(remainingForProbe / 2)));
  const environment = wantsEnvironment ? await raceWithAbort(
    getWslGuestEnvironment(spec.distro, probeBudgetMs, { program, cwd: hostCwd }),
    spec.signal
  ) : null;
  const mayStart = spec.signal?.aborted || !spec.canStart || await spec.canStart();
  if (spec.signal?.aborted || !mayStart || isTooLate()) {
    return notStartedResult(
      !wantsEnvironment || environment !== null,
      !spec.signal?.aborted && isTooLate()
    );
  }
  const argvForm = buildGuestArgv(environment, spec, "argv");
  const fullLine = [program, ...buildWslExecArgs(spec.distro, argvForm, { user: spec.user })];
  const delivery = spec.script !== void 0 && commandLineLength(fullLine) > MAX_COMMAND_LINE_CHARS ? "stdin" : "argv";
  if (delivery === "stdin" && spec.input !== void 0) {
    throw new Error("WSL script is too long to run beside stdin input");
  }
  const argv = delivery === "argv" ? argvForm : buildGuestArgv(environment, spec, "stdin");
  const remainingMs = Math.max(1, deadline - Date.now());
  const result = await (0, import_process_host5.runProcess)({
    program,
    args: buildWslExecArgs(spec.distro, argv, { user: spec.user }),
    cwd: hostCwd,
    env: buildHostEnv(spec.env),
    input: delivery === "stdin" ? spec.script : spec.input,
    timeoutMs: remainingMs,
    maxOutputBytes: spec.maxOutputBytes,
    signal: spec.signal,
    // Root-only kill leaves wsl.exe's Windows-side children (conhost) behind on a wedged distro.
    terminationBarrier: true
  });
  signalWslDistroLaunched(spec.distro);
  return {
    environmentResolved: !wantsEnvironment || environment !== null,
    code: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    timedOut: result.timedOut,
    outputTruncated: result.outputTruncated ?? false
  };
}

// src/main/wsl/filesystem/wsl-guest-drive-path.ts
var DRIVE_PATH = /^([A-Za-z]):[/\\](.*)$/;
function parseDrivePath(path6) {
  const match = DRIVE_PATH.exec(path6);
  return match ? {
    letter: match[1].toLowerCase(),
    // Decode after splitting on `\`: a decoded stand-in `\` is part of a Linux name.
    tail: fromWindowsWslNameChars(match[2].replace(/\\/g, "/").replace(/\/+$/, ""))
  } : null;
}
function wslGuestShellPaths(paths, failureExitCode, literalIndices = /* @__PURE__ */ new Set()) {
  const letters = /* @__PURE__ */ new Set();
  const words = paths.map((path6, index) => {
    const drive = literalIndices.has(index) ? null : parseDrivePath(path6);
    if (!drive) {
      return quotePosixShell(path6);
    }
    letters.add(drive.letter);
    const root = `"\${orca_drive_${drive.letter}%/}"`;
    return drive.tail ? `${root}${quotePosixShell(`/${drive.tail}`)}` : root;
  });
  const prelude = [...letters].map((letter) => {
    const name = `orca_drive_${letter}`;
    return `${name}=$(wslpath -u '${letter.toUpperCase()}:\\' 2>/dev/null) && case "$${name}" in /*) ;; *) false ;; esac || { echo "Orca could not find drive ${letter.toUpperCase()}: in this WSL distro" >&2; exit ${Math.trunc(failureExitCode)}; }; `;
  }).join("");
  return { prelude, words };
}
function guestUncPath(path6) {
  return (process.platform === "win32" ? parseWslUncPath(path6)?.linuxPath : null) ?? path6;
}

// src/main/wsl/execution/wsl-process-failure.ts
var WSL_HOST_FAILURE_EXIT_CODE = 4294967295;
function isWslHostFailureExitCode(code) {
  return typeof code === "number" && code >>> 0 === WSL_HOST_FAILURE_EXIT_CODE;
}
function readWslHostDiagnostic(stdout) {
  return stdout.replaceAll("\0", "").trim();
}
function describeWslProcessFailure(result) {
  const stderr = result.stderr.trim();
  if (stderr) {
    return stderr;
  }
  if (result.timedOut) {
    return "timed out";
  }
  if (isWslHostFailureExitCode(result.code)) {
    const diagnostic = readWslHostDiagnostic(result.stdout);
    return diagnostic ? `wsl.exe: ${diagnostic}` : "wsl.exe could not start the command.";
  }
  return `exited with code ${result.code ?? "unknown"}`;
}

// src/main/workspaces/removal/local-worktree-filesystem.ts
var WSL_FILE_OPERATION_TIMEOUT_MS = 3e4;
function resolveTargetWslDistro(targetPath, options) {
  return wslDistroForCommand(targetPath, options.wslDistro?.trim() || void 0);
}
async function runWslCommand(distro, command, signal) {
  throwIfSignalAborted(signal);
  const cwd = await resolveWslInteropSpawnCwdAsync();
  throwIfSignalAborted(signal);
  const result = await (0, import_process_host6.runProcess)({
    program: (0, import_windows_system_binary2.windowsSystem32Binary)("wsl.exe"),
    args: buildWslExecArgs(distro, ["sh", "-c", command]),
    // wsl.exe writes its own errors as UTF-16 unless asked for UTF-8.
    env: { ...process.env, WSL_UTF8: "1" },
    cwd,
    timeoutMs: WSL_FILE_OPERATION_TIMEOUT_MS
  });
  signalWslDistroLaunched(distro);
  if (result.timedOut) {
    throw new Error(`WSL filesystem command timed out after ${WSL_FILE_OPERATION_TIMEOUT_MS}ms`);
  }
  if (result.code !== 0) {
    throw Object.assign(new Error(describeWslProcessFailure(result)), {
      exitCode: result.code,
      stdoutPrefix: result.stdout.slice(0, 16),
      stderr: result.stderr
    });
  }
  return result.stdout;
}
var WSL_MISSING_PATH_STDERR = /: (?:No such file or directory|Not a directory)\r?\n?$/;
function hasWslMissingPathStderr(error) {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const stderr = "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
  return WSL_MISSING_PATH_STDERR.test(stderr);
}
function isWslMissingPathError(error) {
  return isWslExitCode(error, 1) && hasWslMissingPathStderr(error);
}
function isWslExitCode(error, exitCode) {
  return typeof error === "object" && error !== null && "exitCode" in error && error.exitCode === exitCode;
}
function guestCommand(path6, command) {
  const { prelude, words } = wslGuestShellPaths([guestUncPath(path6)], 2);
  return `${prelude}${command(words[0])}`;
}
async function readWslCheckoutMarkerState(targetPath, options = {}) {
  const distro = resolveTargetWslDistro(targetPath, options);
  if (!distro) {
    return null;
  }
  const stdout = await runWslCommand(
    distro,
    guestCommand(
      targetPath,
      (target) => `orca_git=${target}/.git; ${wslCheckoutMarkerReadBody(options.recognizeAnnexLink)}`
    )
  ).catch((error) => {
    if (isWslMissingPathError(error)) {
      return "absent\n";
    }
    throw error;
  });
  return parseWslCheckoutMarkerOutput(stdout);
}

// src/main/workspaces/removal/symlinked-git-marker.ts
var import_promises9 = require("node:fs/promises");
var import_node_path10 = require("node:path");

// src/shared/git/worktrees/git-worktree-admin.ts
var import_promises8 = require("node:fs/promises");
var import_node_path9 = __toESM(require("node:path"));

// src/shared/git/metadata/git-common-directory.ts
var import_promises6 = require("node:fs/promises");
var import_node_path8 = __toESM(require("node:path"));

// src/shared/git/metadata/git-metadata-path.ts
var import_node_path7 = require("node:path");
var GUEST_ROOTED_PATH = /^\/(?!\/)/;
function resolveGitMetadataPath(basePath, rawPath, options = {}) {
  return resolveGitPathValue(basePath, rawPath.trim(), options);
}
function resolveGitPathValue(basePath, value, options = {}) {
  const platform = options.platform ?? process.platform;
  if (!value) {
    return null;
  }
  if (GUEST_ROOTED_PATH.test(value)) {
    const translated = options.translateGuestPath?.(value) ?? translateGuestPointer(value, basePath, platform, options.wslDistro);
    if (translated) {
      return translated;
    }
  }
  const host = platform === "win32" ? import_node_path7.win32 : import_node_path7.posix;
  return host.isAbsolute(value) ? value : host.resolve(basePath, value);
}
function translateGuestPointer(value, basePath, platform, wslDistro) {
  const baseDistro = parseWslUncPath(basePath)?.distro;
  if (baseDistro) {
    return toWindowsWslPath(value, baseDistro);
  }
  if (platform !== "win32") {
    return null;
  }
  return wslDistro ? toWindowsWslPath(value, wslDistro) : toWindowsWslDrivePath(value);
}
function resolveWorktreeHostPath(worktreePath, options = {}) {
  const resolved3 = resolveGitMetadataPath("", worktreePath, options);
  return resolved3 === worktreePath.trim() ? worktreePath : resolved3;
}

// src/shared/errors/definitive-filesystem-absence.ts
function isDefinitiveAbsence(error) {
  const code = error?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

// src/shared/git/metadata/git-common-directory.ts
async function readGitAdminFile(filePath, signal) {
  signal?.throwIfAborted();
  try {
    return await (0, import_promises6.readFile)(filePath, { encoding: "utf8", signal });
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null;
    }
    throw error;
  }
}
async function resolveGitCommonDirectory(repoPath, options = {}, reader = {
  statPath: async (file) => {
    options.beforeTouch?.();
    return waitForPromiseWithSignal((0, import_promises6.stat)(file), options.signal);
  },
  readPath: async (file) => {
    options.beforeTouch?.();
    return readGitAdminFile(file, options.signal);
  },
  join: import_node_path8.default.join,
  resolvePath: (base, pointer) => resolveGitMetadataPath(base, pointer, options),
  parseMarker: parseGitdirMarkerPayload,
  isMissing: isDefinitiveAbsence
}) {
  const dotGit = reader.join(repoPath, ".git");
  let metadata;
  let gitDir = null;
  try {
    metadata = await reader.statPath(dotGit);
  } catch (error) {
    if (!reader.isMissing(error)) {
      throw error;
    }
    if (await reader.readPath(reader.join(repoPath, "HEAD")) !== null) {
      gitDir = repoPath;
    }
  }
  if (metadata?.isDirectory()) {
    gitDir = dotGit;
  } else if (metadata?.isFile()) {
    const marker = reader.parseMarker(await reader.readPath(dotGit) ?? "");
    if (marker) {
      gitDir = reader.resolvePath(repoPath, marker);
    }
  }
  if (!gitDir) {
    return null;
  }
  const commonDir = (await reader.readPath(reader.join(gitDir, "commondir")))?.trim();
  return commonDir ? reader.resolvePath(gitDir, commonDir) : gitDir;
}

// src/shared/concurrency/map-with-concurrency.ts
function mapWithConcurrency(items, limit, fn) {
  const workerCount = concurrencyWorkerCount(limit, items.length);
  if (items.length <= workerCount) {
    return Promise.all(items.map((item, index) => startWorker(fn, item, index)));
  }
  const results = [];
  let nextIndex = 0;
  return Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await fn(items[index], index);
      }
    })
  ).then(() => results);
}
async function mapWithConcurrencyUntilFailure(items, limit, fn) {
  const results = [];
  const failures2 = [];
  let nextIndex = 0;
  await Promise.all(
    Array.from({ length: concurrencyWorkerCount(limit, items.length) }, async () => {
      while (failures2.length === 0 && nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        try {
          results[index] = await fn(items[index], index);
        } catch (error) {
          failures2.push(error);
        }
      }
    })
  );
  if (failures2.length > 0) {
    throw failures2[0];
  }
  return results;
}
function forEachWithConcurrency(items, limit, fn) {
  const workerCount = concurrencyWorkerCount(limit, items.length);
  if (items.length <= workerCount) {
    return Promise.all(items.map((item, index) => startWorker(fn, item, index))).then(
      () => void 0
    );
  }
  let nextIndex = 0;
  return Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        await fn(items[index], index);
      }
    })
  ).then(() => void 0);
}
function startWorker(fn, item, index) {
  try {
    return fn(item, index);
  } catch (error) {
    return Promise.reject(error);
  }
}
function concurrencyWorkerCount(limit, itemCount) {
  const normalizedLimit = limit === Number.POSITIVE_INFINITY ? itemCount : Number.isFinite(limit) ? Math.floor(limit) : 1;
  return Math.max(1, Math.min(normalizedLimit, itemCount));
}

// src/shared/git/worktrees/git-worktree-ref-reader.ts
var import_node_fs4 = require("node:fs");
var import_promises7 = require("node:fs/promises");
var MAX_REF_FILE_BYTES = 4096;
var NO_FOLLOW_FLAG = import_node_fs4.constants.O_NOFOLLOW;
var STRICT_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
var COMMIT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
var UNRESOLVED_HEAD_REF = "ref: refs/heads/.invalid";
function decodeStrictUtf8(bytes) {
  try {
    return STRICT_UTF8_DECODER.decode(bytes);
  } catch {
    return null;
  }
}
async function tryReadOrFallback(work, signal, onError) {
  try {
    return await work();
  } catch (error) {
    if (isAbortedError(error, signal)) {
      throw error;
    }
    return onError;
  }
}
function trimGitSpace(text) {
  return text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
}
function normalizeGitHeadText(text) {
  const trimmed = trimGitSpace(text);
  const target = trimmed.startsWith("ref:") ? trimGitSpace(trimmed.slice("ref:".length)) : "";
  return target && !/[ \t\n\r]/.test(target) ? `ref: ${target}` : trimmed;
}
function isAbortedError(error, signal) {
  return signal?.aborted === true || error instanceof Error && error.name === "AbortError";
}
function getFsErrorCode(error) {
  return typeof error === "object" && error !== null && "code" in error ? error.code : void 0;
}
async function readBoundedRefContent(filePath, extraFlags, signal) {
  signal?.throwIfAborted();
  const flags = import_node_fs4.constants.O_RDONLY | (import_node_fs4.constants.O_NONBLOCK ?? 0) | extraFlags;
  const openPromise = (0, import_promises7.open)(filePath, flags);
  let handle;
  try {
    handle = await waitForPromiseWithSignal(openPromise, signal);
  } catch (error) {
    void openPromise.then((lateHandle) => lateHandle.close()).catch(() => {
    });
    throw error;
  }
  try {
    const info = await waitForPromiseWithSignal(handle.stat(), signal);
    if (info.isDirectory()) {
      return { kind: "missing", directory: true };
    }
    if (!info.isFile() || info.size > MAX_REF_FILE_BYTES) {
      return { kind: "unresolved" };
    }
    const chunks = [];
    let total = 0;
    for (; ; ) {
      const remaining = MAX_REF_FILE_BYTES + 1 - total;
      const chunkSize = Math.min(Math.max(info.size + 1 - total, 64), remaining);
      const chunk = Buffer.allocUnsafe(chunkSize);
      const { bytesRead } = await waitForPromiseWithSignal(
        handle.read(chunk, 0, chunkSize, null),
        signal
      );
      if (bytesRead === 0) {
        break;
      }
      total += bytesRead;
      if (total > MAX_REF_FILE_BYTES) {
        return { kind: "unresolved" };
      }
      chunks.push(chunk.subarray(0, bytesRead));
      if (bytesRead < chunkSize) {
        break;
      }
    }
    const text = decodeStrictUtf8(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks));
    return text === null ? { kind: "unresolved" } : { kind: "value", value: normalizeGitHeadText(text) };
  } finally {
    await handle.close();
  }
}
async function readAdminRefLink(filePath, signal) {
  let rawTarget;
  try {
    rawTarget = await waitForPromiseWithSignal((0, import_promises7.readlink)(filePath, { encoding: "buffer" }), signal);
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { kind: "missing" };
    }
    if (isAbortedError(error, signal)) {
      throw error;
    }
    return { kind: "unresolved" };
  }
  const target = decodeStrictUtf8(rawTarget);
  if (target === null) {
    return { kind: "unresolved" };
  }
  const normalized = process.platform === "win32" ? target.replaceAll("\\", "/") : target;
  return normalized.startsWith("refs/") ? { kind: "value", value: `ref: ${normalized}` } : { kind: "unresolved" };
}
async function readAdminRefFile(filePath, signal) {
  signal?.throwIfAborted();
  if (NO_FOLLOW_FLAG === void 0) {
    try {
      const entry = await waitForPromiseWithSignal((0, import_promises7.lstat)(filePath), signal);
      if (entry.isSymbolicLink()) {
        return await readAdminRefLink(filePath, signal);
      }
      if (entry.isDirectory()) {
        return { kind: "missing", directory: true };
      }
      if (!entry.isFile()) {
        return { kind: "unresolved" };
      }
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return { kind: "missing" };
      }
      throw error;
    }
    try {
      return await readBoundedRefContent(filePath, 0, signal);
    } catch (error) {
      if (getFsErrorCode(error) === "EISDIR") {
        return { kind: "missing", directory: true };
      }
      if (isDefinitiveAbsence(error)) {
        return { kind: "missing" };
      }
      throw error;
    }
  }
  try {
    return await readBoundedRefContent(filePath, NO_FOLLOW_FLAG, signal);
  } catch (error) {
    const code = getFsErrorCode(error);
    if (code === "ELOOP" || code === "EMLINK") {
      return readAdminRefLink(filePath, signal);
    }
    if (code === "EISDIR") {
      return { kind: "missing", directory: true };
    }
    if (isDefinitiveAbsence(error)) {
      return { kind: "missing" };
    }
    throw error;
  }
}

// src/shared/git/worktrees/git-worktree-admin.ts
var ADMIN_READ_CONCURRENCY = 8;
function hostPathLib(platform = process.platform) {
  return platform === "win32" ? import_node_path9.default.win32 : import_node_path9.default.posix;
}
function hostPathKey(value, platform = process.platform) {
  const unc = parseWslUncPath(value);
  const drive = unc ? toWindowsWslDrivePath(unc.linuxPath) : null;
  const normalized = foldDarwinPrivateTmp(hostPathLib(platform).resolve(drive ?? value), platform);
  return foldWslUncPathCaseInsensitiveParts(normalized) ?? (platform === "win32" || drive ? normalized.toLowerCase() : normalized);
}
async function readWorktreeAdminDirectories(repoPath, options, requireDirectDirectories = false) {
  const rawCommonDir = await resolveGitCommonDirectory(repoPath, options);
  if (!rawCommonDir) {
    throw new Error("Cannot read Git worktree administrative directory.");
  }
  options.beforeTouch?.();
  const commonDir = await waitForPromiseWithSignal((0, import_promises8.realpath)(rawCommonDir), options.signal).catch(
    () => rawCommonDir
  );
  const adminDir = import_node_path9.default.join(commonDir, "worktrees");
  let entries;
  options.beforeTouch?.();
  try {
    entries = await waitForPromiseWithSignal(
      (0, import_promises8.readdir)(adminDir, { withFileTypes: true }),
      options.signal
    );
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return [{ gitDir: commonDir, isMain: true }];
    }
    throw error;
  }
  if (requireDirectDirectories && entries.some((entry) => entry.isSymbolicLink())) {
    throw new Error("Cannot verify linked worktree administration.");
  }
  const linked = await mapWithConcurrencyUntilFailure(
    entries.filter((entry) => entry.isDirectory()),
    ADMIN_READ_CONCURRENCY,
    async (entry) => {
      const gitDir = import_node_path9.default.join(adminDir, entry.name);
      options.beforeTouch?.();
      const gitdir = await readGitAdminFile(import_node_path9.default.join(gitDir, "gitdir"), options.signal).catch(
        (error) => {
          if (error instanceof Error && "code" in error && error.code === "EISDIR") {
            return null;
          }
          throw error;
        }
      );
      const target = gitdir && resolveGitMetadataPath(gitDir, gitdir, options);
      return {
        gitDir,
        ...target ? {
          backlink: gitdir.trimEnd(),
          gitFilePath: target,
          worktreePath: hostPathLib(options.platform).dirname(target)
        } : {}
      };
    }
  );
  return [{ gitDir: commonDir, isMain: true }, ...linked];
}
async function doesLinkedWorktreeAdminMatchPath(adminDir, worktreePath, options = {}, relativeBaseDir = adminDir) {
  const hostPath2 = resolveWorktreeHostPath(worktreePath, options);
  if (!hostPath2) {
    return false;
  }
  const gitdir = await readGitAdminFile(import_node_path9.default.join(adminDir, "gitdir"), options.signal);
  const target = gitdir && resolveGitMetadataPath(relativeBaseDir, gitdir, options);
  const pathLib = hostPathLib(options.platform);
  return !!target && pathLib.basename(target) === ".git" && hostPathKey(pathLib.dirname(target), options.platform) === hostPathKey(hostPath2, options.platform);
}
async function annotateWorktreeLocksFromAdmin(repoPath, worktrees, options = {}) {
  if (!worktrees.some((worktree) => !worktree.isMainWorktree && !worktree.locked)) {
    return worktrees;
  }
  const directories = await readWorktreeAdminDirectories(repoPath, options);
  const locks = /* @__PURE__ */ new Map();
  await mapWithConcurrencyUntilFailure(directories, ADMIN_READ_CONCURRENCY, async (entry) => {
    if (!entry.worktreePath) {
      return;
    }
    options.beforeTouch?.();
    const reason = await readGitAdminFile(import_node_path9.default.join(entry.gitDir, "locked"), options.signal);
    if (reason !== null) {
      locks.set(hostPathKey(entry.worktreePath), reason.trim());
    }
  });
  options.signal?.throwIfAborted();
  return worktrees.map((worktree) => {
    const hostPath2 = resolveWorktreeHostPath(worktree.path, options);
    const reason = hostPath2 ? locks.get(hostPathKey(hostPath2)) : void 0;
    return reason === void 0 ? worktree : { ...worktree, locked: true, ...reason ? { lockReason: reason } : {} };
  });
}

// src/main/workspaces/removal/symlinked-git-marker.ts
var SYMLINK_MARKER_TAG = "#symlink:";
async function adminDirIdentity(adminDir) {
  const { dev, ino } = await (0, import_promises9.stat)(adminDir, { bigint: true });
  return `${adminDir}${SYMLINK_MARKER_TAG}${dev}:${ino}`;
}
async function readSymlinkMarkerIdentity(worktreePath, gitFile) {
  try {
    const [adminDir, checkout] = await Promise.all([(0, import_promises9.realpath)(gitFile), (0, import_promises9.realpath)(worktreePath)]);
    if (!(await (0, import_promises9.lstat)((0, import_node_path10.join)(adminDir, "gitdir"))).isFile()) {
      return void 0;
    }
    return await doesLinkedWorktreeAdminMatchPath(adminDir, checkout) ? await adminDirIdentity(adminDir) : void 0;
  } catch {
    return void 0;
  }
}

// src/main/workspaces/removal/worktree-removal-gitdir-identity.ts
function isAbsentMarkerError(error) {
  const code = getErrorCode(error);
  return code === "ENOENT" || code === "ENOTDIR";
}
async function readCheckoutMarkerState(worktreePath, options = {}) {
  const wslState = await readWslCheckoutMarkerState(worktreePath, options);
  if (wslState) {
    return wslState;
  }
  const gitFile = (0, import_node_path11.join)(worktreePath, ".git");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let entry;
    try {
      entry = await (0, import_promises10.lstat)(gitFile, { bigint: true });
    } catch (error) {
      if (isAbsentMarkerError(error)) {
        return { kind: "absent" };
      }
      throw error;
    }
    if (entry.isSymbolicLink()) {
      const identity = await readSymlinkMarkerIdentity(worktreePath, gitFile);
      const after = await (0, import_promises10.lstat)(gitFile, { bigint: true }).catch(() => void 0);
      if (!after || after.dev !== entry.dev || after.ino !== entry.ino) {
        continue;
      }
      return identity ? { kind: "file", identity } : { kind: "other" };
    }
    try {
      const marker = await readCheckoutMarkerFile(gitFile, entry);
      if (marker.kind === "file") {
        return { kind: "file", identity: `${marker.gitdir}#${entry.ino}` };
      }
      if (marker.kind === "other") {
        return marker;
      }
    } catch (error) {
      if (isAbsentMarkerError(error)) {
        return { kind: "absent" };
      }
      throw error;
    }
  }
  return { kind: "other" };
}

// src/shared/errors/error-message.ts
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/main/git/worktrees/catalog/worktree-path-comparison.ts
var import_node_path12 = require("node:path");

// src/main/wsl/filesystem/wsl-automount-roots.ts
var DEFAULT_WSL_AUTOMOUNT_ROOT = "/mnt/";
var wslAutomountRoots = /* @__PURE__ */ new Map();
var changeListeners = /* @__PURE__ */ new Set();
function distroKey(distro) {
  return distro.trim().toLowerCase();
}
function wslAutomountRootFor(distro) {
  return wslAutomountRoots.get(distroKey(distro)) ?? DEFAULT_WSL_AUTOMOUNT_ROOT;
}
function notifyWslAutomountRootsChanged() {
  for (const listener of changeListeners) {
    listener();
  }
}
function wslDrivePathUnderRoots(path6, roots) {
  for (const root of roots) {
    const prefix = root.endsWith("/") ? root : `${root}/`;
    const drive = path6.startsWith(prefix) ? /^([a-z])(\/.*)?$/i.exec(path6.slice(prefix.length)) : null;
    if (drive) {
      return `${drive[1].toUpperCase()}:${(drive[2] ?? "/").replace(/\//g, "\\")}`;
    }
  }
  return null;
}
function parseWslAutomountRoot(drivePath) {
  const match = drivePath?.trim().match(/^(\/(?:[^\n]*\/)?)[a-zA-Z]\/?$/);
  return match ? match[1] : null;
}

// src/main/git/command-runner/host-routing/wsl-path-translation.ts
function translateUncArgForWsl(arg) {
  return parseWslPath(arg)?.linuxPath ?? arg;
}
function translateWslOutputPaths(output, originalCwd, options = {}) {
  return output.replace(
    /(?<=worktree )(\/.+)$/gm,
    (linuxPath) => translateWslOutputPath(linuxPath, originalCwd, options)
  );
}
function translateWslOutputPath(linuxPath, originalCwd, options = {}) {
  const wsl = parseWslPath(originalCwd);
  const distro = wsl?.distro ?? options.wslDistro;
  if (!distro || !linuxPath.startsWith("/")) {
    return linuxPath;
  }
  const root = wslAutomountRootFor(distro);
  const drive = wsl || !/^[a-z](?:\/|$)/.test(linuxPath.slice(root.length)) ? null : wslDrivePathUnderRoots(linuxPath, [root]);
  if (drive) {
    return drive.replace(/\\/g, "/");
  }
  const toWindows = wsl && isDrvfsLinuxPath(wsl.linuxPath) ? toWindowsWslUncPath : toWindowsWslPath;
  return toWindows(linuxPath, distro);
}

// src/main/git/worktrees/catalog/worktree-path-comparison.ts
function canonicalWorktreePath(pathValue, platform = process.platform) {
  if (isPosixAbsolutePath(pathValue)) {
    return canonicalPosixPath(pathValue, platform);
  }
  const wslKey = wslUncComparisonKey(pathValue);
  if (wslKey) {
    return wslKey;
  }
  return platform === "win32" || looksLikeWindowsPath(pathValue) ? import_node_path12.win32.normalize(import_node_path12.win32.resolve(pathValue)).toLowerCase() : canonicalPosixPath(pathValue, platform);
}
function hasDotSegment(pathValue) {
  const len = pathValue.length;
  let idx = pathValue.indexOf("/.");
  while (idx !== -1) {
    const after = idx + 2;
    if (after === len || pathValue.charCodeAt(after) === 47) {
      return true;
    }
    if (pathValue.charCodeAt(after) === 46 && (after + 1 === len || pathValue.charCodeAt(after + 1) === 47)) {
      return true;
    }
    idx = pathValue.indexOf("/.", after);
  }
  return false;
}
function isAlreadyNormalizedPosixAbsolutePath(pathValue) {
  if (pathValue.charCodeAt(0) !== 47) {
    return false;
  }
  if (pathValue.length === 1) {
    return true;
  }
  return pathValue.charCodeAt(pathValue.length - 1) !== 47 && !pathValue.includes("//") && !hasDotSegment(pathValue);
}
function canonicalPosixPath(pathValue, platform) {
  const normalized = isAlreadyNormalizedPosixAbsolutePath(pathValue) ? pathValue : import_node_path12.posix.resolve(pathValue);
  return foldDarwinPrivateTmp(normalized, platform);
}
function wslUncComparisonKey(pathValue) {
  const folded = foldWslUncPathCaseInsensitiveParts(pathValue);
  if (!folded) {
    return null;
  }
  return (foldWslUncPathCaseInsensitiveParts(import_node_path12.win32.normalize(pathValue)) ?? folded).replace(
    /\/+$/,
    ""
  );
}
function sharedComparisonPlatform(leftPath, rightPath, platform) {
  const leftIsPosix = isPosixAbsolutePath(leftPath);
  if (leftIsPosix || isPosixAbsolutePath(rightPath)) {
    return leftIsPosix && isPosixAbsolutePath(rightPath) ? platform : null;
  }
  return platform === "win32" || isWindowsAbsolutePathLike(leftPath) || isWindowsAbsolutePathLike(rightPath) ? "win32" : platform;
}
function areWorktreePathsEqual(leftPath, rightPath, platform = process.platform) {
  if (leftPath === rightPath) {
    return true;
  }
  const keyPlatform = sharedComparisonPlatform(leftPath, rightPath, platform);
  return keyPlatform !== null && canonicalWorktreePath(leftPath, keyPlatform) === canonicalWorktreePath(rightPath, keyPlatform);
}
function looksLikeWindowsPath(pathValue) {
  return isWindowsAbsolutePathLike(pathValue);
}
function resolveRevParsePath(repoPath, value) {
  if (import_node_path12.posix.isAbsolute(value) || import_node_path12.win32.isAbsolute(value)) {
    return value;
  }
  return looksLikeWindowsPath(repoPath) ? import_node_path12.win32.resolve(repoPath, value) : import_node_path12.posix.resolve(repoPath, value);
}
function translateWorktreePath(worktreePath, repoPath, options = {}) {
  const prefix = "worktree ";
  const translated = translateWslOutputPaths(`${prefix}${worktreePath}`, repoPath, options);
  return translated.startsWith(prefix) ? translated.slice(prefix.length) : worktreePath;
}

// src/shared/git/commands/git-error-text.ts
function getGitErrorText(error) {
  if (typeof error !== "object" || error === null) {
    return errorMessage(error);
  }
  const values = ["message", "stderr", "stdout"].map((key2) => error[key2]).filter((value) => typeof value === "string");
  return values.join("\n");
}

// src/shared/git/worktrees/git-worktree-command-capabilities.ts
function isUnsupportedWorktreeListZError(error) {
  if (isGitUsageExitError(error)) {
    return true;
  }
  return /(?:unknown|invalid|unrecognized) (?:switch|option).*`?-?z'?/i.test(getGitErrorText(error));
}
function isUnsupportedRevParsePathFormatError(error) {
  return /(?:unknown|invalid|unrecognized).*(?:--path-format|path-format)/i.test(
    getGitErrorText(error)
  );
}
function hasUnsupportedRevParsePathFormatEcho(output) {
  return output.split(/\r?\n/).some((line) => line.startsWith("--path-format"));
}

// src/shared/concurrency/capability-probe-cache.ts
var CapabilityProbeCache = class {
  constructor(retryIntervalMs, maxEntries = Number.POSITIVE_INFINITY) {
    this.retryIntervalMs = retryIntervalMs;
    this.maxEntries = maxEntries;
  }
  retryIntervalMs;
  maxEntries;
  retryAfterByCapability = /* @__PURE__ */ new Map();
  probesByCapability = /* @__PURE__ */ new Map();
  supportedCapabilities = /* @__PURE__ */ new Set();
  shouldTry(capability, nowMs = Date.now()) {
    const retryAfterMs2 = this.retryAfterByCapability.get(capability);
    if (retryAfterMs2 === void 0) {
      return true;
    }
    if (nowMs < retryAfterMs2) {
      return false;
    }
    this.retryAfterByCapability.delete(capability);
    return true;
  }
  isKnownSupported(capability) {
    return this.supportedCapabilities.has(capability);
  }
  rememberSupported(capability) {
    this.retryAfterByCapability.delete(capability);
    this.supportedCapabilities.delete(capability);
    this.supportedCapabilities.add(capability);
    this.trimSettledEntries();
  }
  rememberUnsupported(capability, nowMs = Date.now()) {
    this.supportedCapabilities.delete(capability);
    this.retryAfterByCapability.set(capability, nowMs + this.retryIntervalMs);
    this.trimSettledEntries();
  }
  async runWithFallback(capability, runPreferred, runFallback, isUnsupportedError) {
    if (this.supportedCapabilities.has(capability)) {
      return this.runPreferredOrFallback(capability, runPreferred, runFallback, isUnsupportedError);
    }
    if (!this.shouldTry(capability)) {
      return runFallback();
    }
    const inFlightProbe2 = this.probesByCapability.get(capability);
    if (inFlightProbe2) {
      const outcome = await inFlightProbe2;
      if (outcome === "unsupported" || !this.shouldTry(capability)) {
        return runFallback();
      }
      return this.runPreferredOrFallback(capability, runPreferred, runFallback, isUnsupportedError);
    }
    let settleProbe;
    const probe = new Promise((resolve8) => {
      settleProbe = resolve8;
    });
    this.probesByCapability.set(capability, probe);
    try {
      return await this.runPreferredOrFallback(
        capability,
        runPreferred,
        runFallback,
        isUnsupportedError,
        settleProbe
      );
    } finally {
      if (this.probesByCapability.get(capability) === probe) {
        this.probesByCapability.delete(capability);
      }
      settleProbe("unknown");
    }
  }
  clear() {
    this.retryAfterByCapability.clear();
    this.probesByCapability.clear();
    this.supportedCapabilities.clear();
  }
  trimSettledEntries() {
    while (this.supportedCapabilities.size > this.maxEntries) {
      const oldest = this.supportedCapabilities.values().next();
      if (oldest.done) {
        break;
      }
      this.supportedCapabilities.delete(oldest.value);
    }
    while (this.retryAfterByCapability.size > this.maxEntries) {
      const oldest = this.retryAfterByCapability.keys().next();
      if (oldest.done) {
        break;
      }
      this.retryAfterByCapability.delete(oldest.value);
    }
  }
  async runPreferredOrFallback(capability, runPreferred, runFallback, isUnsupportedError, settleProbe) {
    try {
      const result = await runPreferred();
      const outcome = this.retryAfterByCapability.has(capability) ? "unsupported" : "supported";
      if (outcome === "supported") {
        this.rememberSupported(capability);
      }
      settleProbe?.(outcome);
      return result;
    } catch (error) {
      if (!isUnsupportedError(error)) {
        settleProbe?.("unknown");
        throw error;
      }
      this.rememberUnsupported(capability);
      settleProbe?.("unsupported");
      return runFallback();
    }
  }
};

// src/shared/git/commands/git-capability-cache.ts
var GIT_CAPABILITY_RETRY_INTERVAL_MS = 30 * 6e4;
var GitCapabilityCache = class extends CapabilityProbeCache {
  constructor() {
    super(GIT_CAPABILITY_RETRY_INTERVAL_MS);
  }
};

// src/main/git/command-runner/host-routing/wsl-linked-worktree-git-routing.ts
var import_node_path14 = require("node:path");

// src/main/git/command-runner/host-routing/wsl-linked-worktree-git-route-probe.ts
var fsPromises = __toESM(require("node:fs/promises"));
var import_node_path13 = require("node:path");
var WINDOWS_DRIVE_PATH = /^[A-Za-z]:[/\\]/;
function parseLinkedGitdir(content) {
  const firstLine = content.split(/\r?\n/, 1)[0] ?? "";
  return firstLine.match(/^gitdir:\s*(\S.*?)\s*$/i)?.[1] ?? null;
}
var defaultWslLinkedWorktreeRoutingFileSystem = {
  stat: (path6) => fsPromises.stat(path6),
  readFile: (path6) => fsPromises.readFile(path6, "utf8")
};
async function probeWslLinkedWorktreeGitRoute(cwd, fileSystem) {
  let candidate = cwd;
  const driveRoot = import_node_path13.win32.parse(candidate).root;
  while (true) {
    const markerPath = import_node_path13.win32.join(candidate, ".git");
    try {
      const marker = await fileSystem.stat(markerPath);
      if (!marker.isFile()) {
        return { usesHostGit: false, known: true };
      }
      const gitdir = parseLinkedGitdir(await fileSystem.readFile(markerPath));
      return gitdir === null ? { usesHostGit: false, known: false } : { usesHostGit: WINDOWS_DRIVE_PATH.test(gitdir), known: true };
    } catch (error) {
      const code = error && typeof error === "object" ? error.code : null;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw error;
      }
    }
    if (candidate === driveRoot) {
      return { usesHostGit: false, known: true };
    }
    candidate = import_node_path13.win32.dirname(candidate);
  }
}

// src/main/git/command-runner/host-routing/wsl-linked-worktree-git-routing.ts
var WSL_LINKED_WORKTREE_ROUTE_TTL_MS = 3e4;
var WSL_LINKED_WORKTREE_ROUTE_CACHE_PRUNE_THRESHOLD = 512;
var WSL_LINKED_WORKTREE_ROUTE_PROBE_TIMEOUT_MS = 5e3;
var WSL_LINKED_WORKTREE_ROUTE_MAX_PROBES_PER_CWD = 2;
var WSL_LINKED_WORKTREE_ROUTE_MAX_PROBES_TOTAL = 32;
var WSL_LINKED_WORKTREE_ROUTE_RETRY_BASE_MS = 1e3;
var WSL_LINKED_WORKTREE_ROUTE_RETRY_MAX_MS = 3e4;
var routeByCwd = /* @__PURE__ */ new Map();
var pendingRoutes = /* @__PURE__ */ new Map();
var transientFailuresByCwd = /* @__PURE__ */ new Map();
var activeProbeCountByCwd = /* @__PURE__ */ new Map();
var activeProbeCount = 0;
var routeProbeGeneration = 0;
var nextRoutePruneAt = 0;
function isWslLinkedWorktreeGitRoutingCandidate(cwd, wslDistro, platform = process.platform) {
  return platform === "win32" && Boolean(wslDistro) && /^[A-Za-z]:[/\\]/.test(cwd);
}
function normalize(path6) {
  return import_node_path14.win32.resolve(path6);
}
function cachedRoute(cwd, now) {
  const exact = routeByCwd.get(cwd);
  if (!exact) {
    return void 0;
  }
  if (exact.expiresAt <= now) {
    routeByCwd.delete(cwd);
    return void 0;
  }
  return exact.usesHostGit;
}
function rememberRoute(cwd, usesHostGit, now) {
  const expiresAt = now + WSL_LINKED_WORKTREE_ROUTE_TTL_MS;
  if (routeByCwd.size >= WSL_LINKED_WORKTREE_ROUTE_CACHE_PRUNE_THRESHOLD && now >= nextRoutePruneAt) {
    for (const [cachedCwd, route] of routeByCwd) {
      if (route.expiresAt <= now) {
        routeByCwd.delete(cachedCwd);
      }
    }
    nextRoutePruneAt = now + WSL_LINKED_WORKTREE_ROUTE_TTL_MS;
  }
  routeByCwd.set(cwd, { usesHostGit, expiresAt });
  return usesHostGit;
}
function routingAbortError() {
  return Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
}
function rememberTransientFailure(cwd, now) {
  const count = (transientFailuresByCwd.get(cwd)?.count ?? 0) + 1;
  const retryDelay = count === 1 ? 0 : Math.min(
    WSL_LINKED_WORKTREE_ROUTE_RETRY_BASE_MS * 2 ** Math.min(count - 2, 10),
    WSL_LINKED_WORKTREE_ROUTE_RETRY_MAX_MS
  );
  if (!transientFailuresByCwd.has(cwd) && transientFailuresByCwd.size >= WSL_LINKED_WORKTREE_ROUTE_CACHE_PRUNE_THRESHOLD) {
    const oldest = transientFailuresByCwd.keys().next().value;
    if (oldest !== void 0) {
      transientFailuresByCwd.delete(oldest);
    }
  }
  transientFailuresByCwd.delete(cwd);
  transientFailuresByCwd.set(cwd, { count, retryAfter: now + retryDelay });
}
function canStartRouteProbe(cwd, now) {
  const failure = transientFailuresByCwd.get(cwd);
  return Boolean(
    (!failure || failure.retryAfter <= now) && (activeProbeCountByCwd.get(cwd) ?? 0) < WSL_LINKED_WORKTREE_ROUTE_MAX_PROBES_PER_CWD && activeProbeCount < WSL_LINKED_WORKTREE_ROUTE_MAX_PROBES_TOTAL
  );
}
function trackRouteProbe(cwd) {
  const generation = routeProbeGeneration;
  activeProbeCount += 1;
  activeProbeCountByCwd.set(cwd, (activeProbeCountByCwd.get(cwd) ?? 0) + 1);
  return () => {
    if (generation !== routeProbeGeneration) {
      return;
    }
    activeProbeCount -= 1;
    const remaining = (activeProbeCountByCwd.get(cwd) ?? 1) - 1;
    if (remaining === 0) {
      activeProbeCountByCwd.delete(cwd);
    } else {
      activeProbeCountByCwd.set(cwd, remaining);
    }
  };
}
function waitForRouteUnlessAborted(route, signal) {
  if (!signal) {
    return route;
  }
  if (signal.aborted) {
    return Promise.reject(routingAbortError());
  }
  return new Promise((resolve8, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(routingAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    route.then(
      (result) => {
        signal.removeEventListener("abort", onAbort);
        resolve8(result);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}
function discoverRoute(cwd, fileSystem, now) {
  return new Promise((resolve8) => {
    const generation = routeProbeGeneration;
    let settled = false;
    const finish = (usesHostGit, known) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (generation !== routeProbeGeneration) {
        resolve8(false);
        return;
      }
      if (known) {
        transientFailuresByCwd.delete(cwd);
        resolve8(rememberRoute(cwd, usesHostGit, now()));
      } else {
        rememberTransientFailure(cwd, now());
        resolve8(usesHostGit);
      }
    };
    const timer = setTimeout(() => finish(false, false), WSL_LINKED_WORKTREE_ROUTE_PROBE_TIMEOUT_MS);
    timer.unref();
    const releaseProbe = trackRouteProbe(cwd);
    void probeWslLinkedWorktreeGitRoute(cwd, fileSystem).then(
      ({ usesHostGit, known }) => {
        releaseProbe();
        finish(usesHostGit, known);
      },
      () => {
        releaseProbe();
        finish(false, false);
      }
    );
  });
}
async function prepareWslLinkedWorktreeGitRouting(cwd, wslDistro, options = {}) {
  const platform = options.platform ?? process.platform;
  const fileSystem = options.fileSystem ?? defaultWslLinkedWorktreeRoutingFileSystem;
  const now = options.now ?? Date.now;
  if (!isWslLinkedWorktreeGitRoutingCandidate(cwd, wslDistro, platform)) {
    return false;
  }
  if (options.signal?.aborted) {
    throw routingAbortError();
  }
  const normalizedCwd = normalize(cwd);
  const cached2 = cachedRoute(normalizedCwd, now());
  if (cached2 !== void 0) {
    return cached2;
  }
  const pending4 = pendingRoutes.get(normalizedCwd);
  if (pending4) {
    return waitForRouteUnlessAborted(pending4, options.signal);
  }
  if (!canStartRouteProbe(normalizedCwd, now())) {
    return false;
  }
  const discovery = discoverRoute(normalizedCwd, fileSystem, now);
  const route = discovery.finally(() => {
    if (pendingRoutes.get(normalizedCwd) === route) {
      pendingRoutes.delete(normalizedCwd);
    }
  });
  pendingRoutes.set(normalizedCwd, route);
  return waitForRouteUnlessAborted(route, options.signal);
}
function usesHostGitForWslLinkedWorktree(cwd, wslDistro, platform = process.platform, now = Date.now) {
  return isWslLinkedWorktreeGitRoutingCandidate(cwd, wslDistro, platform) && cachedRoute(normalize(cwd), now()) === true;
}

// src/main/git/command-runner/host-routing/git-capability-state.ts
var localCapabilitiesByExecutionHost = /* @__PURE__ */ new Map();
var MAX_LOCAL_GIT_CAPABILITY_HOSTS = 128;
function getLocalGitExecutionHostKey(target) {
  const wslDistro = target.wslDistro ?? (target.cwd ? parseWslUncPath(target.cwd)?.distro : void 0);
  return wslDistro ? `wsl:${wslDistro}` : "local";
}
function getLocalGitCapabilityCache(target = {}) {
  const executionHost = getLocalGitExecutionHostKey(target);
  let cache3 = localCapabilitiesByExecutionHost.get(executionHost);
  if (!cache3) {
    cache3 = new GitCapabilityCache();
  }
  localCapabilitiesByExecutionHost.delete(executionHost);
  localCapabilitiesByExecutionHost.set(executionHost, cache3);
  while (localCapabilitiesByExecutionHost.size > MAX_LOCAL_GIT_CAPABILITY_HOSTS) {
    const oldest = localCapabilitiesByExecutionHost.keys().next().value;
    if (oldest === void 0) {
      break;
    }
    localCapabilitiesByExecutionHost.delete(oldest);
  }
  return cache3;
}
function withLocalGitCapabilityCacheForExecution(target, run) {
  if (!target.cwd || !isWslLinkedWorktreeGitRoutingCandidate(target.cwd, target.wslDistro)) {
    try {
      return run(getLocalGitCapabilityCache(target));
    } catch (error) {
      return Promise.reject(error);
    }
  }
  return prepareWslLinkedWorktreeGitRouting(target.cwd, target.wslDistro, {
    signal: target.signal
  }).then(
    (usesHostGit) => run(
      getLocalGitCapabilityCache(
        usesHostGit ? { cwd: target.cwd } : { cwd: target.cwd, wslDistro: target.wslDistro }
      )
    )
  );
}

// src/shared/git/paths/git-cquoted-path.ts
var utf8Decoder = new TextDecoder("utf-8", { ignoreBOM: true });
function isOctal(char) {
  return char !== void 0 && char >= "0" && char <= "7";
}
function decodeGitCQuotedPath(value) {
  if (value.length < 2 || value[0] !== '"' || value.at(-1) !== '"') {
    return value;
  }
  const closingQuote = value.length - 1;
  let decoded = "";
  for (let index = 1; index < closingQuote; index += 1) {
    if (value[index] !== "\\") {
      const backslash = value.indexOf("\\", index);
      const spanEnd = backslash === -1 ? closingQuote : backslash;
      decoded += value.slice(index, spanEnd);
      index = spanEnd - 1;
      continue;
    }
    index += 1;
    const escaped = value[index];
    switch (escaped) {
      case "a":
        decoded += "\x07";
        break;
      case "b":
        decoded += "\b";
        break;
      case "f":
        decoded += "\f";
        break;
      case "n":
        decoded += "\n";
        break;
      case "r":
        decoded += "\r";
        break;
      case "t":
        decoded += "	";
        break;
      case "v":
        decoded += "\v";
        break;
      case "\\":
      case '"':
        decoded += escaped;
        break;
      default:
        if (isOctal(escaped)) {
          const bytes = [];
          let octalStart = index;
          while (octalStart < closingQuote) {
            let octal = value.charCodeAt(octalStart) - 48;
            let octalEnd = octalStart;
            while (octalEnd + 1 < closingQuote && octalEnd - octalStart < 2 && isOctal(value[octalEnd + 1])) {
              octalEnd += 1;
              octal = octal * 8 + value.charCodeAt(octalEnd) - 48;
            }
            bytes.push(octal);
            index = octalEnd;
            if (value[index + 1] !== "\\" || !isOctal(value[index + 2])) {
              break;
            }
            octalStart = index + 2;
          }
          decoded += utf8Decoder.decode(Uint8Array.from(bytes));
        } else {
          decoded += escaped;
        }
        break;
    }
  }
  return decoded;
}

// src/shared/git/worktrees/git-worktree-porcelain-parser.ts
var utf8Encoder = new TextEncoder();
var utf8Decoder2 = new TextDecoder();
var fieldBuffer = new Uint8Array(1024);
function detachPorcelainString(value) {
  if (value.length < 13) {
    return value;
  }
  if (value.length * 3 > fieldBuffer.length) {
    return utf8Decoder2.decode(utf8Encoder.encode(value));
  }
  const { written } = utf8Encoder.encodeInto(value, fieldBuffer);
  return utf8Decoder2.decode(fieldBuffer.subarray(0, written));
}
function parseWorktreeList(output, options = {}) {
  const worktrees = [];
  const blocks = options.nulDelimited ? splitNulWorktreeList(output) : splitLineWorktreeList(output);
  for (const lines of blocks) {
    if (lines.length === 0) {
      continue;
    }
    let path6 = "";
    let head = "";
    let branch = "";
    let isBare = false;
    let isSparse = false;
    let locked = false;
    let lockReason = "";
    let prunable = false;
    let prunableReason = "";
    for (const line of lines) {
      if (line.startsWith("worktree ")) {
        path6 = detachPorcelainString(line.slice("worktree ".length));
      } else if (line.startsWith("HEAD ")) {
        head = detachPorcelainString(line.slice("HEAD ".length));
      } else if (line.startsWith("branch ")) {
        const ref = line.slice("branch ".length);
        branch = ref.startsWith("refs/heads/") ? detachPorcelainString(ref) : "";
      } else if (line === "bare") {
        isBare = true;
      } else if (line === "sparse") {
        isSparse = true;
      } else if (line === "locked" || line.startsWith("locked ")) {
        locked = true;
        const rawReason = line.slice("locked".length).trim();
        lockReason = detachPorcelainString(
          options.nulDelimited ? rawReason : decodeGitCQuotedPath(rawReason)
        );
      } else if (line === "prunable" || line.startsWith("prunable ")) {
        prunable = true;
        const rawReason = line.slice("prunable".length).trim();
        prunableReason = detachPorcelainString(
          options.nulDelimited ? rawReason : decodeGitCQuotedPath(rawReason)
        );
      }
    }
    if (path6) {
      worktrees.push({
        path: path6,
        head,
        branch,
        isBare,
        ...isSparse ? { isSparse } : {},
        ...locked ? { locked: true } : {},
        ...lockReason ? { lockReason } : {},
        ...prunable ? { prunable: true } : {},
        ...prunableReason ? { prunableReason } : {},
        isMainWorktree: worktrees.length === 0
      });
    }
  }
  return worktrees;
}
function splitLineWorktreeList(output) {
  return output.trim().split(/\r?\n\r?\n/).map((block) => block.trim().split(/\r?\n/));
}
function splitNulWorktreeList(output) {
  if (!output.includes("\0")) {
    return splitLineWorktreeList(output);
  }
  const blocks = [];
  let currentBlock = [];
  for (const field of output.split("\0")) {
    if (field) {
      currentBlock.push(field);
      continue;
    }
    if (currentBlock.length > 0) {
      blocks.push(currentBlock);
      currentBlock = [];
    }
  }
  if (currentBlock.length > 0) {
    blocks.push(currentBlock);
  }
  return blocks;
}

// src/shared/process-streams/bounded-child-output-drain.ts
var EXIT_DRAIN_QUIET_MS = 1e3;
var EXIT_DRAIN_MAX_MS = 3e3;
var INCOMPLETE_STDOUT = "ERR_ORCA_CHILD_STDOUT_DRAIN_INCOMPLETE";
function isIncompleteChildOutput(error) {
  return typeof error === "object" && error !== null && "code" in error && error.code === INCOMPLETE_STDOUT;
}
function boundChildOutputAfterExit(child) {
  child.once("exit", () => {
    const { stdout, stderr } = child;
    const streams = [stdout, stderr];
    let timer;
    let confirm;
    const paused = () => streams.some((stream) => stream && !stream.destroyed && stream.isPaused());
    const clearDrain = () => {
      clearTimeout(deadline);
      clearTimeout(timer);
      clearImmediate(confirm);
      for (const stream of streams) {
        stream?.off("data", arm);
        stream?.off("resume", arm);
      }
    };
    const closeOutput = () => {
      clearDrain();
      if (stdout && !stdout.readableEnded) {
        child.emit(
          "error",
          Object.assign(new Error("Git stdout did not finish after exit."), {
            code: INCOMPLETE_STDOUT
          })
        );
      }
      stdout?.destroy();
      stderr?.destroy();
    };
    const arm = () => {
      if (paused()) {
        return;
      }
      if (confirm) {
        clearImmediate(confirm);
        confirm = void 0;
      }
      if (timer) {
        timer.refresh();
        return;
      }
      timer = setTimeout(() => {
        timer = void 0;
        confirm = setImmediate(() => {
          confirm = void 0;
          if (!paused()) {
            closeOutput();
          }
        });
      }, EXIT_DRAIN_QUIET_MS);
    };
    const deadline = setTimeout(closeOutput, EXIT_DRAIN_MAX_MS);
    for (const stream of streams) {
      stream?.on("data", arm);
      stream?.on("resume", arm);
    }
    child.once("close", clearDrain);
    arm();
  });
}

// src/main/git/worktrees/catalog/worktree-prunable-probe.ts
var import_promises11 = require("node:fs/promises");

// src/main/wsl/filesystem/wsl-stop-tripwire-scope.ts
var import_node_async_hooks = require("node:async_hooks");
var tripwireScope = new import_node_async_hooks.AsyncLocalStorage();
function withWslStopTripwire(unlessStopped, work) {
  const scope = { unlessStopped, active: true, outer: tripwireScope.getStore() };
  const end = () => {
    scope.active = false;
  };
  let result;
  try {
    result = tripwireScope.run(scope, work);
  } catch (error) {
    end();
    throw error;
  }
  if (result instanceof Promise) {
    result.then(end, end);
  } else {
    end();
  }
  return result;
}
function throwIfWslStopTripped() {
  for (let scope = tripwireScope.getStore(); scope; scope = scope.outer) {
    if (scope.active) {
      scope.unlessStopped();
    }
  }
}

// src/main/git/worktrees/catalog/worktree-prunable-probe.ts
var PRUNABLE_EXISTENCE_PROBE_CONCURRENCY = 8;
async function annotatePrunableByExistence(worktrees, repoPath, options = {}) {
  const annotated = [...worktrees];
  await waitForPromiseWithSignal(
    mapWithConcurrencyUntilFailure(
      worktrees,
      PRUNABLE_EXISTENCE_PROBE_CONCURRENCY,
      async (worktree, index) => {
        throwIfSignalAborted(options.signal);
        if (!worktree || worktree.isMainWorktree || worktree.isBare || worktree.locked || worktree.prunable) {
          return;
        }
        throwIfWslStopTripped();
        try {
          await (0, import_promises11.stat)(translateWorktreePath(worktree.path, repoPath, options));
        } catch (err) {
          if (getErrorCode(err) === "ENOENT") {
            annotated[index] = { ...worktree, prunable: true };
          }
        }
      }
    ),
    options.signal
  );
  throwIfSignalAborted(options.signal);
  return annotated;
}

// src/main/observability/tracer.ts
var import_node_async_hooks2 = require("node:async_hooks");
var import_node_crypto = require("node:crypto");

// src/shared/observability/credential-assignment-redaction.ts
var CREDENTIAL_ASSIGNMENT = /(?<![\w-])(?:\\?["'])?([\w-]+)(?:\\?["'])?\s*[:=]\s*/g;
var CREDENTIAL_NAME = /(?:apikey|token|secret|password|bearer|authorization|privkey|privatekey|secretkey)$/i;
var BARE_CREDENTIAL_NAME = /^(?:api[-_]?key|token|secret|password|bearer|authorization)$/i;
var AUTH_SCHEME = /(?:Basic|Bearer|Token)[^\S\r\n\u2028\u2029]+/iy;
var LINE_END = /[\r\n\u2028\u2029]/;
var isCredentialName = (name) => CREDENTIAL_NAME.test(name.replace(/[-_]/g, ""));
function credentialValueSpan(input, start) {
  const escaped = input[start] === "\\" && /["']/.test(input[start + 1] ?? "");
  const quote = input[start + (escaped ? 1 : 0)];
  if (quote !== '"' && quote !== "'") {
    AUTH_SCHEME.lastIndex = start;
    let end2 = AUTH_SCHEME.test(input) ? AUTH_SCHEME.lastIndex : start;
    while (end2 < input.length && !/\s/.test(input[end2])) {
      end2++;
    }
    return { end: end2, quoteSize: 0, closed: false };
  }
  const quoteSize = escaped ? 2 : 1;
  let end = start + quoteSize;
  while (end < input.length && !LINE_END.test(input[end])) {
    let slashes = 0;
    while (input[end] === "\\") {
      slashes++;
      end++;
    }
    if (input[end] === quote && (escaped ? slashes % 4 === 1 : slashes % 2 === 0)) {
      return { end: end + 1, quoteSize, closed: true };
    }
    if (end < input.length && !LINE_END.test(input[end])) {
      end++;
    }
  }
  return { end, quoteSize, closed: false };
}
function redactCredentialAssignments(input) {
  const parts = [];
  let copiedThrough = 0;
  CREDENTIAL_ASSIGNMENT.lastIndex = 0;
  for (let match = CREDENTIAL_ASSIGNMENT.exec(input); match; match = CREDENTIAL_ASSIGNMENT.exec(input)) {
    if (!isCredentialName(match[1])) {
      continue;
    }
    const start = CREDENTIAL_ASSIGNMENT.lastIndex;
    const span = credentialValueSpan(input, start);
    const quote = input.slice(start, start + span.quoteSize);
    const preserveLabel = !BARE_CREDENTIAL_NAME.test(match[1]);
    parts.push(
      input.slice(copiedThrough, match.index),
      preserveLabel ? input.slice(match.index, start) + quote : "",
      "[redacted:labeled-kv]",
      preserveLabel && span.closed ? quote : ""
    );
    copiedThrough = span.end;
    CREDENTIAL_ASSIGNMENT.lastIndex = span.end;
  }
  if (parts.length === 0) {
    return input;
  }
  parts.push(input.slice(copiedThrough));
  return parts.join("");
}

// src/shared/observability/jwt-redaction.ts
var JWT_PART_MIN = 10;
function isJwtPartChar(code) {
  return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || code === 95 || code === 45;
}
function jwtPartEnd(input, start) {
  let end = start;
  while (end < input.length && isJwtPartChar(input.charCodeAt(end))) {
    end++;
  }
  return end;
}
function replaceJwts(input, marker) {
  const parts = [];
  let copiedThrough = 0;
  let from = 0;
  for (let start = input.indexOf("eyJ"); start !== -1; start = input.indexOf("eyJ", from)) {
    const header = jwtPartEnd(input, start + 3);
    from = header;
    if (header - (start + 3) < JWT_PART_MIN || input[header] !== ".") {
      continue;
    }
    const payload = jwtPartEnd(input, header + 1);
    if (payload - (header + 1) < JWT_PART_MIN || input[payload] !== ".") {
      continue;
    }
    const signature = jwtPartEnd(input, payload + 1);
    if (signature - (payload + 1) < JWT_PART_MIN) {
      continue;
    }
    parts.push(input.slice(copiedThrough, start), marker);
    copiedThrough = signature;
    from = signature;
  }
  if (parts.length === 0) {
    return input;
  }
  parts.push(input.slice(copiedThrough));
  return parts.join("");
}

// src/shared/observability/server-path-redaction.ts
var SERVER_PATH_KEY_EXACT = /* @__PURE__ */ new Set([
  "cwd",
  "workdir",
  "working_dir",
  "working_directory",
  "worktree_root",
  "repo_root",
  "workspace_root",
  "home_dir",
  "homedir"
]);
var SERVER_PATH_KEY_SUFFIX = /(?:^|[._-])(?:path|dir|cwd)$/i;
var QUOTED_FORWARD_SLASH_WSL_PATH_SOURCE = /(["'`])\/\/wsl(?:\$|\.localhost)?[\\/](?:(?!\1)[^<>\n\r])+\1/.source;
var UNQUOTED_FORWARD_SLASH_WSL_PATH_SOURCE = /(?<![A-Za-z0-9._/-])\/\/wsl(?:\$|\.localhost)?[\\/](?:\\ |[^\s"'`<>)])*/.source;
var SERVER_PATH_PATTERNS = [
  /file:\/\/[^\s"'`<>)]+/gi,
  /(["'`])(?:\/[A-Za-z0-9._-]+\/|~[\\/])(?:(?!\1)[^<>\n\r])+\1/gi,
  new RegExp(QUOTED_FORWARD_SLASH_WSL_PATH_SOURCE, "gi"),
  /(["'`])[A-Za-z]:[\\/](?:(?!\1)[^<>\n\r])+\1/gi,
  /(["'`])\\\\[^\\\s"'`<>\n\r)]+\\(?:(?!\1)[^<>\n\r])+\1/gi,
  new RegExp(UNQUOTED_FORWARD_SLASH_WSL_PATH_SOURCE, "gi"),
  /(?<![A-Za-z0-9._/-])~[\\/](?:\\ |[^\s"'`<>)])+/g,
  /(?<![A-Za-z0-9./])\/[A-Za-z0-9._-]+\/(?:\\ |[^\s"'`<>)]*)/g,
  /(?<![A-Za-z0-9])[A-Za-z]:[\\/](?:\\ |[^\s"'`<>\n\r)]*)/gi,
  /\\\\[^\\\s"'`<>\n\r)]+\\(?:\\ |[^\s"'`<>\n\r)]*)/gi,
  /%(?:USERPROFILE|APPDATA|LOCALAPPDATA|HOMEDRIVE|HOMEPATH)%[^\s"'`<>)]*/gi
];
function isServerPathKey(key2) {
  const normalized = key2.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  return SERVER_PATH_KEY_EXACT.has(normalized) || SERVER_PATH_KEY_SUFFIX.test(normalized);
}
function redactServerPaths(input) {
  if (typeof input !== "string" || input.length === 0) {
    return input;
  }
  let out = input;
  for (const pattern of SERVER_PATH_PATTERNS) {
    out = out.replace(pattern, "[redacted:path]");
  }
  return out;
}

// src/shared/observability/redactor.ts
var STANDALONE_BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
var PROVIDER_PATTERNS = [
  { tag: "anthropic-key", re: /sk-ant-[a-zA-Z0-9_-]{40,}/g },
  { tag: "openai-key", re: /sk-(?:proj-)?[a-zA-Z0-9_-]{32,}/g },
  { tag: "github-token", re: /gh[pousr]_[A-Za-z0-9]{36,}/g },
  { tag: "github-token", re: /github_pat_[A-Za-z0-9_]{22,}/g },
  { tag: "aws-access-key-id", re: /AKIA[0-9A-Z]{16}/g },
  {
    tag: "aws-secret-access-key",
    re: /aws_secret_access_key\s*[:=]\s*[A-Za-z0-9/+=]{40}/gi
  },
  // Same matches as /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, without its
  // rescan of a long run from every "eyJ" inside it.
  { tag: "jwt", replace: replaceJwts },
  { tag: "slack-token", re: /xox[baprsoe]-[A-Za-z0-9-]{10,}/g },
  {
    tag: "pem",
    // Keep complete blocks independent and remove unfinished secret suffixes.
    re: /-----BEGIN [A-Z ]+-----[\s\S]*?(?:-----END [A-Z ]+-----|(?![\s\S]))/g
  }
];
var URL_USERINFO = /(https?:\/\/)([^/@\s]+)@/g;
var ENV_LINE = /^[^\S\r\n\u2028\u2029]*([A-Z_][A-Z0-9_]*)[^\S\r\n\u2028\u2029]*=[^\S\r\n\u2028\u2029]*\S.*/my;
var HORIZONTAL_WHITESPACE_RUN = /[^\S\r\n\u2028\u2029]*/y;
var LINE_TERMINATORS = ["\n", "\r", "\u2028", "\u2029"];
var CLIENT_ATTR_BLOCKLIST = /* @__PURE__ */ new Set([
  "env",
  "environment",
  "env_vars",
  "api_key",
  "api-key",
  "apikey",
  "authorization",
  "bearer",
  "cookie",
  "password",
  "set-cookie",
  "secret",
  "token",
  "proxy-authorization",
  "headers.authorization"
]);
var SERVER_ATTR_BLOCKLIST_EXTRA = /* @__PURE__ */ new Set([
  "install_id",
  "installid",
  "distinct_id",
  "distinctid"
]);
function shouldDropAttributeKey(key2, mode) {
  const k = key2.toLowerCase();
  const normalized = k.replace(/[^a-z0-9]+/g, "");
  if (CLIENT_ATTR_BLOCKLIST.has(k)) {
    return true;
  }
  if (/\b(api[-_]?key|token|secret|password|bearer|authorization|private[-_]?key)\b/i.test(key2) || /(apikey|token|secret|password|authorization|bearer|privkey|privatekey)/.test(normalized)) {
    return true;
  }
  if (mode === "server" && SERVER_ATTR_BLOCKLIST_EXTRA.has(k)) {
    return true;
  }
  return false;
}
function redactString(input, mode = "client") {
  if (typeof input !== "string" || input.length === 0) {
    return input;
  }
  let out = input;
  for (const pattern of PROVIDER_PATTERNS) {
    const marker = `[redacted:${pattern.tag}]`;
    out = "re" in pattern ? out.replace(pattern.re, marker) : pattern.replace(out, marker);
  }
  out = redactCredentialAssignments(out).replace(STANDALONE_BEARER, "[redacted:labeled-kv]");
  out = out.replace(URL_USERINFO, "$1[redacted]@");
  out = redactEnvironmentLines(out);
  return mode === "server" ? redactServerPaths(out) : out;
}
function skipHorizontalWhitespace(input, index) {
  const length = input.length;
  while (index < length) {
    const code = input.charCodeAt(index);
    if (code === 32 || code === 9 || code === 11 || code === 12) {
      index++;
    } else if (code < 128) {
      return index;
    } else {
      HORIZONTAL_WHITESPACE_RUN.lastIndex = index;
      HORIZONTAL_WHITESPACE_RUN.test(input);
      if (HORIZONTAL_WHITESPACE_RUN.lastIndex === index) {
        return index;
      }
      index = HORIZONTAL_WHITESPACE_RUN.lastIndex;
    }
  }
  return index;
}
function redactEnvironmentLines(input) {
  const parts = [];
  let copiedThrough = 0;
  let start = 0;
  const nextTerminator = [-2, -2, -2, -2];
  while (start < input.length) {
    const content = skipHorizontalWhitespace(input, start);
    if (content === input.length) {
      break;
    }
    const code = input.charCodeAt(content);
    if (code >= 65 && code <= 90 || code === 95) {
      ENV_LINE.lastIndex = start;
      const match = ENV_LINE.exec(input);
      if (match) {
        parts.push(input.slice(copiedThrough, start), `${match[1]}=[redacted:env-value]`);
        copiedThrough = ENV_LINE.lastIndex;
        start = copiedThrough + 1;
        continue;
      }
    }
    let terminator = -1;
    for (let kind = 0; kind < LINE_TERMINATORS.length; kind++) {
      let next = nextTerminator[kind];
      if (next !== -1 && next < content) {
        next = input.indexOf(LINE_TERMINATORS[kind], content);
        nextTerminator[kind] = next;
      }
      if (next !== -1 && (terminator === -1 || next < terminator)) {
        terminator = next;
      }
    }
    if (terminator === -1) {
      break;
    }
    start = terminator + 1;
  }
  if (parts.length === 0) {
    return input;
  }
  parts.push(input.slice(copiedThrough));
  return parts.join("");
}
function redactValue(value, mode = "client", seen = /* @__PURE__ */ new WeakSet()) {
  if (value === null || value === void 0) {
    return value;
  }
  if (typeof value === "string") {
    return redactString(value, mode);
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    return value.map((entry) => redactValue(entry, mode, seen));
  }
  if (value instanceof Date) {
    return value;
  }
  if (typeof value === "object") {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (shouldDropAttributeKey(k, mode)) {
        continue;
      }
      out[k] = mode === "server" && typeof v === "string" && isServerPathKey(k) ? "[redacted:path]" : redactValue(v, mode, seen);
    }
    return out;
  }
  return `[unsupported:${typeof value}]`;
}
function redactAttributes(attrs, mode = "client") {
  const out = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (shouldDropAttributeKey(k, mode)) {
      continue;
    }
    out[k] = mode === "server" && typeof v === "string" && isServerPathKey(k) ? "[redacted:path]" : redactValue(v, mode);
  }
  return out;
}
function redactSpan(span, mode = "client") {
  const redactedAttrs = redactAttributes(span.attributes, mode);
  const redactedEvents = span.events.map((ev) => ({
    name: ev.name,
    timeUnixNano: ev.timeUnixNano,
    attributes: redactAttributes(ev.attributes, mode)
  }));
  const exit = span.exit.cause ? { _tag: span.exit._tag, cause: redactString(span.exit.cause, mode) } : { _tag: span.exit._tag };
  return {
    name: span.name,
    traceId: span.traceId,
    spanId: span.spanId,
    ...span.parentSpanId ? { parentSpanId: span.parentSpanId } : {},
    kind: span.kind,
    startTimeUnixNano: span.startTimeUnixNano,
    endTimeUnixNano: span.endTimeUnixNano,
    durationMs: span.durationMs,
    attributes: redactedAttrs,
    events: redactedEvents,
    exit
  };
}

// src/main/observability/tracer.ts
var noopSpan = {
  traceId: "",
  spanId: "",
  setAttribute() {
  },
  addEvent() {
  },
  fail() {
  },
  interrupt() {
  },
  end() {
  }
};
var activeSink = null;
var activeDrainSink = null;
var contextStorage = new import_node_async_hooks2.AsyncLocalStorage();
function genTraceId() {
  return (0, import_node_crypto.randomBytes)(16).toString("hex");
}
function genSpanId() {
  return (0, import_node_crypto.randomBytes)(8).toString("hex");
}
function nowUnixNano() {
  return BigInt(Date.now()) * 1000000n;
}
function hasActiveTraceSink() {
  return activeSink !== null;
}
function flushActiveSink() {
  try {
    activeSink?.flush();
  } catch {
  }
}
function drainActiveSinkAsync() {
  const sink = activeSink;
  if (!sink?.flushAsync || activeDrainSink === sink) {
    return;
  }
  activeDrainSink = sink;
  try {
    void sink.flushAsync().catch(() => {
    }).finally(() => {
      if (activeDrainSink === sink) {
        activeDrainSink = null;
      }
    });
  } catch {
    if (activeDrainSink === sink) {
      activeDrainSink = null;
    }
  }
}
async function withSpan(name, fn, options) {
  const span = startSpan(name, options);
  try {
    const result = await contextStorage.run(
      { traceId: span.traceId, spanId: span.spanId },
      () => fn(span)
    );
    span.end();
    return result;
  } catch (err) {
    span.fail(err);
    throw err;
  }
}
function startSpan(name, options) {
  if (!activeSink) {
    return noopSpan;
  }
  const parent = contextStorage.getStore();
  const traceId = parent?.traceId ?? genTraceId();
  const spanId = genSpanId();
  const startTimeUnixNano = nowUnixNano();
  const pending4 = {
    name,
    traceId,
    spanId,
    parentSpanId: parent?.spanId,
    kind: options?.kind ?? "internal",
    startTimeUnixNano,
    attributes: new Map(Object.entries(options?.attributes ?? {})),
    events: [],
    exit: null,
    ended: false
  };
  const finalize = (exit) => {
    if (pending4.ended) {
      return;
    }
    pending4.ended = true;
    pending4.exit = exit;
    const endTimeUnixNano = nowUnixNano();
    const durationMs = Number(endTimeUnixNano - pending4.startTimeUnixNano) / 1e6;
    const record = {
      name: pending4.name,
      traceId: pending4.traceId,
      spanId: pending4.spanId,
      ...pending4.parentSpanId ? { parentSpanId: pending4.parentSpanId } : {},
      kind: pending4.kind,
      startTimeUnixNano: String(pending4.startTimeUnixNano),
      endTimeUnixNano: String(endTimeUnixNano),
      durationMs,
      attributes: Object.fromEntries(pending4.attributes),
      events: pending4.events,
      exit
    };
    if (options?.shouldRecord && !options.shouldRecord(record)) {
      return;
    }
    const redacted = redactSpan(record, "client");
    try {
      activeSink?.push({ type: "effect-span", ...redacted });
    } catch {
    }
  };
  return {
    traceId,
    spanId,
    setAttribute(key2, value) {
      pending4.attributes.set(key2, value);
    },
    addEvent(eventName, attributes) {
      pending4.events.push({
        name: eventName,
        timeUnixNano: String(nowUnixNano()),
        attributes: attributes ?? {}
      });
    },
    fail(cause) {
      const causeStr = cause instanceof Error ? formatError(cause) : String(cause);
      finalize({ _tag: "Failure", cause: causeStr });
    },
    interrupt(cause) {
      finalize({ _tag: "Interrupted", ...cause ? { cause } : {} });
    },
    end() {
      finalize({ _tag: "Success" });
    }
  };
}
function formatError(err) {
  const head = `${err.name}: ${err.message}`;
  return err.stack ? `${head}
${err.stack}` : head;
}

// src/main/observability/git-operation-cause.ts
var import_node_async_hooks3 = require("node:async_hooks");
var import_node_crypto2 = require("node:crypto");
var causes = new import_node_async_hooks3.AsyncLocalStorage();
function runWithGitCause(cause, identity, run) {
  if (!hasActiveTraceSink()) {
    return run();
  }
  const parent = causes.getStore();
  const scope = {
    ...cause,
    reason: parent?.active ? parent.reason : cause.reason,
    ...identity ? {
      commonDirHash: (0, import_node_crypto2.createHash)("sha256").update(identity.namespace).update("\0").update(identity.commonDir).digest("hex").slice(0, 16)
    } : {},
    active: true
  };
  return causes.run(scope, async () => {
    try {
      return await run();
    } finally {
      scope.active = false;
    }
  });
}
function getGitOperationCause() {
  const scope = causes.getStore();
  return scope?.active ? scope : void 0;
}

// src/main/git/command-runner/admission/git-operation-executor.ts
var import_node_async_hooks4 = require("node:async_hooks");
var operations = new import_node_async_hooks4.AsyncLocalStorage();
function resolveGitAdmissionTier(tier) {
  const scope = operations.getStore();
  return tier ?? (scope?.active ? scope.tier : void 0) ?? "status";
}

// src/main/observability/git-execution-spans.ts
var GIT_ACTION_NAMES = {
  worktree: ["list", "add", "remove", "move", "prune", "lock", "unlock", "repair"],
  remote: ["get-url", "set-url", "add", "remove", "rename", "show"]
};
var GIT_FAST_SUCCESS_THRESHOLD_MS = 250;
var GIT_FAST_SUCCESS_WINDOW_MS = 6e4;
var GIT_FAST_SUCCESS_BUDGET_PER_WINDOW = 60;
var GIT_SAMPLING_MAX_BUCKETS = 512;
var GIT_GLOBAL_OPTIONS_WITH_OPERAND = /* @__PURE__ */ new Set([
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--config-env",
  "--namespace",
  "--exec-path",
  "--super-prefix",
  "--pathspec-from-file"
]);
var GIT_GLOBAL_FLAGS = /* @__PURE__ */ new Set([
  "--bare",
  "--no-pager",
  "--paginate",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--no-optional-locks",
  "--pathspec-file-nul"
]);
var gitSamplingBuckets = /* @__PURE__ */ new Map();
function gitSubcommandIndex(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg) {
      continue;
    }
    if (arg === "--") {
      return -1;
    }
    if (GIT_GLOBAL_OPTIONS_WITH_OPERAND.has(arg)) {
      index += 1;
      continue;
    }
    if (arg.startsWith("--git-dir=") || arg.startsWith("--work-tree=") || arg.startsWith("--config-env=") || arg.startsWith("--namespace=") || arg.startsWith("--exec-path=") || arg.startsWith("--super-prefix=") || arg.startsWith("--pathspec-from-file=") || arg.startsWith("-c") && arg.length > 2 || arg.startsWith("-C") && arg.length > 2) {
      continue;
    }
    if (GIT_GLOBAL_FLAGS.has(arg)) {
      continue;
    }
    if (arg.startsWith("-")) {
      continue;
    }
    return index;
  }
  return -1;
}
function gitSubcommandFromArgs(args) {
  return args[gitSubcommandIndex(args)] ?? "<none>";
}
function gitArgvShape(args) {
  const index = gitSubcommandIndex(args);
  if (index < 0) {
    return "<none>";
  }
  const subcommand = args[index] ?? "<none>";
  let name = /^[a-z][a-z0-9-]*$/.test(subcommand) ? subcommand : "<none>";
  const action = args[index + 1];
  if (Object.hasOwn(GIT_ACTION_NAMES, subcommand) && GIT_ACTION_NAMES[subcommand].includes(action)) {
    name += ` ${action}`;
  }
  for (let i = index + 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      break;
    }
    const flag = /^(--[a-z][a-z0-9-]*)(?:=|$)/.exec(arg)?.[1] ?? /^(-[a-zA-Z])/.exec(arg)?.[1];
    if (flag) {
      return `${name} ${flag}`;
    }
  }
  return name;
}
function gitCommandVariant(args) {
  const index = gitSubcommandIndex(args);
  switch (args[index]) {
    case "worktree": {
      const operation = args[index + 1];
      if (operation === "list") {
        return args.includes("-z") ? "worktree-list-z" : "worktree-list-legacy";
      }
      return operation === "add" || operation === "remove" || operation === "move" ? `worktree-${operation}` : "worktree-other";
    }
    case "for-each-ref":
      return args.includes("--sort=-committerdate") ? "refs-date-sort" : "refs-other";
    case "fetch":
      return args.some((arg) => arg.startsWith("+refs/heads/") && arg.includes(":refs/")) ? "fetch-exact-base" : "fetch-other";
    case "rev-parse":
      return args.includes("--git-path") ? "git-path" : "rev-parse-other";
    default:
      return "other";
  }
}
function describeGitFailure(cause) {
  const details = [];
  if (cause && typeof cause === "object") {
    if ("code" in cause && typeof cause.code === "number") {
      details.push(`exit ${cause.code}`);
    }
    if ("signal" in cause && typeof cause.signal === "string") {
      details.push(`signal ${cause.signal}`);
    }
  }
  return details.length > 0 ? `Git command failed (${details.join(", ")})` : "Git command failed";
}
function safeGitSpan(span) {
  return {
    ...span,
    fail(cause) {
      const name = cause instanceof Error ? cause.name : void 0;
      span.fail(
        name === "AbortError" ? "Git command cancelled" : name === "GitCommandTimeoutError" ? "Git command timed out" : describeGitFailure(cause)
      );
    },
    interrupt() {
      span.interrupt("Git command cancelled");
    }
  };
}
function pruneGitSamplingBuckets(nowMs) {
  for (const [key2, bucket] of gitSamplingBuckets) {
    if (nowMs - bucket.windowStartMs >= GIT_FAST_SUCCESS_WINDOW_MS) {
      gitSamplingBuckets.delete(key2);
    }
  }
  while (gitSamplingBuckets.size > GIT_SAMPLING_MAX_BUCKETS) {
    let oldestKey;
    let oldestWindowStartMs = Number.POSITIVE_INFINITY;
    for (const [key2, bucket] of gitSamplingBuckets) {
      if (bucket.windowStartMs < oldestWindowStartMs) {
        oldestKey = key2;
        oldestWindowStartMs = bucket.windowStartMs;
      }
    }
    if (oldestKey === void 0) {
      return;
    }
    gitSamplingBuckets.delete(oldestKey);
  }
}
function gitSamplingKey(meta) {
  return `${gitSubcommandFromArgs(meta.args)}\0${meta.cwd ?? "<none>"}`;
}
function shouldRecordGitSpan(meta, record) {
  if (record.exit._tag !== "Success" || record.durationMs >= GIT_FAST_SUCCESS_THRESHOLD_MS) {
    return true;
  }
  const nowMs = Number(BigInt(record.startTimeUnixNano) / 1000000n);
  pruneGitSamplingBuckets(nowMs);
  const key2 = gitSamplingKey(meta);
  const bucket = gitSamplingBuckets.get(key2);
  if (!bucket) {
    gitSamplingBuckets.set(key2, { windowStartMs: nowMs, emitted: 1 });
    pruneGitSamplingBuckets(nowMs);
    return true;
  }
  if (bucket.emitted < GIT_FAST_SUCCESS_BUDGET_PER_WINDOW) {
    bucket.emitted += 1;
    return true;
  }
  return false;
}
function addGitAttributes(span, meta) {
  span.setAttribute("git.subcommand", gitSubcommandFromArgs(meta.args));
  span.setAttribute("git.arg_count", meta.args.length);
  span.setAttribute("git.variant", gitCommandVariant(meta.args));
  const cause = getGitOperationCause();
  span.setAttribute("git.caller", cause?.reason ?? "unattributed");
  span.setAttribute("git.argv_shape", gitArgvShape(meta.args));
  const tier = resolveGitAdmissionTier(meta.admissionTier);
  span.setAttribute("git.admission_tier", tier);
  span.setAttribute("git.foreground", tier === "status" ? "unknown" : tier === "interactive");
  if (cause) {
    span.setAttribute("git.operation", cause.family);
    span.setAttribute("git.reason", cause.reason);
    span.setAttribute("git.cache", cause.cache);
    span.setAttribute("git.common_dir_hash", cause.commonDirHash ?? "unknown");
  }
  if (meta.cwd) {
    span.setAttribute("cwd", meta.cwd);
  }
}
async function withGitSpan(meta, fn) {
  if (!hasActiveTraceSink()) {
    return fn(startSpan("git.exec"));
  }
  return withSpan(
    "git.exec",
    async (span) => {
      addGitAttributes(span, meta);
      const safeSpan = safeGitSpan(span);
      try {
        return await fn(safeSpan);
      } catch (error) {
        safeSpan.fail(error instanceof Error ? error : "Git command failed");
        throw error;
      }
    },
    { attributes: { kind: "git" }, shouldRecord: (record) => shouldRecordGitSpan(meta, record) }
  );
}

// src/shared/git/fetch/git-fetch-head-lock.ts
var path3 = __toESM(require("node:path"));
var import_promises12 = require("node:fs/promises");

// src/shared/git/commands/git-operation-lock.ts
var lanes = /* @__PURE__ */ new Map();
function abortError() {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}
async function waitForPredecessor(predecessor, signal) {
  if (!signal) {
    await predecessor.catch(() => void 0);
    return;
  }
  if (signal.aborted) {
    throw abortError();
  }
  let rejectAbort;
  const aborted = new Promise((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = () => rejectAbort(abortError());
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    await Promise.race([predecessor.catch(() => void 0), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
async function runWithGitOperationLock(key2, signal, run, releaseAfter) {
  const predecessor = lanes.get(key2)?.tail ?? Promise.resolve();
  let release2;
  const current = new Promise((resolve8) => {
    release2 = resolve8;
  });
  const lane = { tail: predecessor.catch(() => void 0).then(() => current), release: release2 };
  lanes.set(key2, lane);
  void lane.tail.then(() => {
    if (lanes.get(key2) === lane) {
      lanes.delete(key2);
    }
  });
  try {
    await waitForPredecessor(predecessor, signal);
    return await run();
  } finally {
    const termination = releaseAfter?.();
    if (termination) {
      void termination.then(lane.release, lane.release);
    } else {
      lane.release();
    }
  }
}

// src/shared/git/fetch/git-fetch-head-lock.ts
function abortError2() {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}
function resolveGitFetchHeadCommand(args, initialCwd) {
  let cwd = initialCwd;
  let gitDir;
  const subcommandIndex = findGitSubcommandIndex(args);
  for (let index = 0; index < args.length && index !== subcommandIndex; index += 1) {
    const arg = args[index];
    if (arg === "-C" && args[index + 1]) {
      cwd = path3.resolve(cwd, args[index + 1]);
      index += 1;
      continue;
    }
    if (arg.startsWith("-C") && arg.length > 2) {
      cwd = path3.resolve(cwd, arg.slice(2));
      continue;
    }
    if (arg === "--git-dir" && args[index + 1]) {
      gitDir = path3.resolve(cwd, args[index + 1]);
      index += 1;
      continue;
    }
    if (arg.startsWith("--git-dir=")) {
      gitDir = path3.resolve(cwd, arg.slice("--git-dir=".length));
      continue;
    }
    if (GIT_GLOBAL_OPTIONS_WITH_VALUE.has(arg)) {
      index += 1;
    }
  }
  const subcommand = args[subcommandIndex];
  if (subcommand === "pull") {
    return { needsLock: true, cwd, gitDir };
  }
  if (subcommand !== "fetch") {
    return { needsLock: false, cwd, gitDir };
  }
  let writesFetchHead = true;
  let updatesRemoteTrackingRef = false;
  for (const arg of args.slice(subcommandIndex + 1)) {
    if (arg === "--no-write-fetch-head") {
      writesFetchHead = false;
    } else if (arg === "--write-fetch-head") {
      writesFetchHead = true;
    } else if (arg.includes(":refs/remotes/")) {
      updatesRemoteTrackingRef = true;
    }
  }
  return { needsLock: writesFetchHead || updatesRemoteTrackingRef, cwd, gitDir };
}
function hostPath() {
  return process.platform === "win32" ? path3.win32 : path3.posix;
}
function resolveMetadataPointer(basePath, rawPointer) {
  if (process.platform === "win32" && !isWslUncPath(basePath)) {
    const drivePath = toWindowsWslDrivePath(rawPointer);
    if (drivePath) {
      return drivePath;
    }
  }
  return hostPath().resolve(basePath, rawPointer);
}
function canonicalizeFetchHeadLockKey(key2) {
  if (process.platform !== "win32") {
    return key2;
  }
  return foldWslUncPathCaseInsensitiveParts(key2) ?? key2;
}
async function realpathOrResolve(target, signal) {
  try {
    return await waitForPromiseWithSignal((0, import_promises12.realpath)(target), signal);
  } catch {
    if (signal?.aborted) {
      throw abortError2();
    }
    return hostPath().resolve(target);
  }
}
async function fetchLockPath(worktreePath, signal, explicitGitDir) {
  let current = await realpathOrResolve(worktreePath, signal);
  let gitDir = explicitGitDir;
  while (!gitDir) {
    const dotGitPath = hostPath().join(current, ".git");
    try {
      const metadata = await waitForPromiseWithSignal((0, import_promises12.stat)(dotGitPath), signal);
      if (metadata.isDirectory()) {
        gitDir = dotGitPath;
        break;
      }
      const contents = await (0, import_promises12.readFile)(dotGitPath, { encoding: "utf-8", signal });
      const marker = parseGitdirMarkerPayload(contents);
      if (marker) {
        gitDir = resolveMetadataPointer(current, marker);
        break;
      }
    } catch {
      if (signal?.aborted) {
        throw abortError2();
      }
    }
    const parent = hostPath().dirname(current);
    if (parent === current) {
      gitDir = hostPath().join(current, ".git");
      break;
    }
    current = parent;
  }
  let commonGitDir = gitDir;
  try {
    const contents = await (0, import_promises12.readFile)(hostPath().join(gitDir, "commondir"), {
      encoding: "utf-8",
      signal
    });
    if (contents.trim()) {
      commonGitDir = resolveMetadataPointer(gitDir, contents.trim());
    }
  } catch {
    if (signal?.aborted) {
      throw abortError2();
    }
  }
  const canonicalGitDir = await realpathOrResolve(commonGitDir, signal);
  return canonicalizeFetchHeadLockKey(hostPath().join(canonicalGitDir, "FETCH_HEAD"));
}
async function runWithGitFetchHeadLock(worktreePath, signal, run, explicitGitDir, releaseAfter) {
  const key2 = await fetchLockPath(worktreePath, signal, explicitGitDir);
  return runWithGitOperationLock(key2, signal, run, releaseAfter);
}

// src/shared/git/fetch/git-fetch-ref-race.ts
var import_promises13 = require("node:timers/promises");

// src/shared/text/owned-utf16-suffix.ts
var COPY_BLOCK_CODE_UNITS = 4 * 1024;
function copyUtf16SuffixToOwnedString(value, suffixCodeUnits) {
  const suffixLength = Math.max(0, Math.min(value.length, suffixCodeUnits));
  const start = value.length - suffixLength;
  const blocks = [];
  const codeUnits = [];
  codeUnits.length = Math.min(COPY_BLOCK_CODE_UNITS, suffixLength);
  for (let offset = start; offset < value.length; offset += COPY_BLOCK_CODE_UNITS) {
    const blockLength = Math.min(COPY_BLOCK_CODE_UNITS, value.length - offset);
    codeUnits.length = blockLength;
    for (let index = 0; index < blockLength; index += 1) {
      codeUnits[index] = value.charCodeAt(offset + index);
    }
    blocks.push(String.fromCharCode(...codeUnits));
  }
  return blocks.join("");
}

// src/shared/text/own-retained-string.ts
var MIN_SLICED_STRING_LENGTH = 13;
var SCRATCH_MAX_CODE_UNITS = 4096;
var ROUND_TRIP_PROBE = "\uD800a\uDFFF\0\u6F22";
var copyString = null;
function detectBufferCopier() {
  const buffer = globalThis.Buffer;
  if (typeof buffer?.from !== "function" || typeof buffer?.allocUnsafe !== "function") {
    return null;
  }
  let scratch;
  try {
    scratch = buffer.allocUnsafe(SCRATCH_MAX_CODE_UNITS * 2);
    const probeBytes = ROUND_TRIP_PROBE.length * 2;
    scratch.write(ROUND_TRIP_PROBE, 0, probeBytes, "utf16le");
    if (scratch.toString("utf16le", 0, probeBytes) !== ROUND_TRIP_PROBE || buffer.from(ROUND_TRIP_PROBE, "utf16le").toString("utf16le") !== ROUND_TRIP_PROBE) {
      return null;
    }
  } catch {
    return null;
  }
  return (value) => {
    if (value.length <= SCRATCH_MAX_CODE_UNITS) {
      const bytes = value.length * 2;
      scratch.write(value, 0, bytes, "utf16le");
      return scratch.toString("utf16le", 0, bytes);
    }
    return buffer.from(value, "utf16le").toString("utf16le");
  };
}
function resolveCopyString() {
  if (!copyString) {
    copyString = detectBufferCopier() ?? ((value) => copyUtf16SuffixToOwnedString(value, value.length));
  }
  return copyString;
}
function ownRetainedString(value) {
  if (value.length < MIN_SLICED_STRING_LENGTH) {
    return value;
  }
  return resolveCopyString()(value);
}

// src/shared/terminal/protocol/escape/ansi-escape-sequences.ts
var CSI_SEQUENCE_PATTERN = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g;
var OSC_INTRODUCER_PATTERN = /\u001b\]|\u009d/;
var STRING_INTRODUCER_PATTERN = /\u001b[P_^X]|[\u0090\u0098\u009e\u009f]/;
var CONTROL_STRING_INTRODUCER_PATTERN = /\u001b[\]P_^X]|[\u0090\u0098\u009d-\u009f]/;
var ANSI_INTRODUCER_PATTERN = /[\u001b\u0090\u0098\u009b\u009d-\u009f]/;
function nextSt(value, payloadStart, search) {
  if (search.start >= payloadStart || search.cursor === value.length) {
    return;
  }
  for (let index = Math.max(search.cursor, payloadStart); index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    const width = unit === 156 ? 1 : unit === 27 && value.charCodeAt(index + 1) === 92 ? 2 : 0;
    if (width) {
      search.start = index;
      search.end = index + width;
      search.cursor = search.end;
      return;
    }
  }
  search.start = -1;
  search.cursor = value.length;
}
function createAnsiSpanCollector(value) {
  let block = "";
  const blocks = [];
  const appendSpan = (start, end) => {
    while (start < end) {
      const next = Math.min(end, start + 4096 - block.length);
      block += value.slice(start, next);
      start = next;
      if (block.length === 4096) {
        blocks.push(ownRetainedString(block));
        block = "";
      }
    }
  };
  return {
    appendSpan,
    finish: () => {
      if (block) {
        blocks.push(ownRetainedString(block));
      }
      return blocks.join("");
    }
  };
}
function stripControlStrings(value, osc) {
  if (!(osc ? OSC_INTRODUCER_PATTERN : STRING_INTRODUCER_PATTERN).test(value)) {
    return value;
  }
  const st = { cursor: 0, start: -1, end: 0 };
  let bel = -1;
  let belExhausted = false;
  let spanStart = 0;
  let collector;
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    let width = 0;
    if (unit === 27) {
      const next = value.charCodeAt(index + 1);
      if (osc ? next === 93 : next === 80 || next === 95 || next === 94 || next === 88) {
        width = 2;
      }
    } else if (osc ? unit === 157 : unit === 144 || unit === 152 || unit === 158 || unit === 159) {
      width = 1;
    }
    if (!width) {
      continue;
    }
    const payloadStart = index + width;
    nextSt(value, payloadStart, st);
    if (osc && bel < payloadStart && !belExhausted) {
      bel = value.indexOf("\x07", payloadStart);
      belExhausted = bel === -1;
    }
    const useBel = osc && bel >= payloadStart && (st.start < payloadStart || bel < st.start);
    const end = useBel ? bel + 1 : st.start >= payloadStart ? st.end : -1;
    if (end === -1) {
      continue;
    }
    collector ??= createAnsiSpanCollector(value);
    collector.appendSpan(spanStart, index);
    spanStart = end;
    index = end - 1;
  }
  if (!collector) {
    return value;
  }
  collector.appendSpan(spanStart, value.length);
  return collector.finish();
}
function stripGenericEscapes(value) {
  let index = value.indexOf("\x1B");
  let spanStart = 0;
  let collector;
  while (index !== -1) {
    let end = index + 1;
    let unit = value.charCodeAt(end);
    while (unit >= 32 && unit <= 47) {
      end += 1;
      unit = value.charCodeAt(end);
    }
    if (unit >= 48 && unit <= 126) {
      collector ??= createAnsiSpanCollector(value);
      collector.appendSpan(spanStart, index);
      end += 1;
      spanStart = end;
    }
    index = value.indexOf("\x1B", end);
  }
  if (!collector) {
    return value;
  }
  collector.appendSpan(spanStart, value.length);
  return collector.finish();
}
function stripAnsiEscapeSequences(value) {
  if (!ANSI_INTRODUCER_PATTERN.test(value)) {
    return value;
  }
  const stripped = CONTROL_STRING_INTRODUCER_PATTERN.test(value) ? stripControlStrings(stripControlStrings(value, true), false) : value;
  const withoutCsi = stripped.replace(CSI_SEQUENCE_PATTERN, "");
  return stripGenericEscapes(withoutCsi);
}

// src/shared/source-control/recovery/source-control-push-failure.ts
var PUSH_FAILURE_SUMMARY_SCAN_CODE_UNITS = 64 * 1024;

// src/shared/git/remotes/git-remote-error.ts
var URL_USERPASS_PATTERN = /[^\s/@:?#]+:[^\s/?#]+@/y;
var HTTPS_TOKEN_URL_PATTERN = /(https?:\/\/)[^\s/@:?#]+@/gi;
function stripCredentialsFromMessage(message) {
  const spans = [];
  let retainedStart = 0;
  for (let separator = message.indexOf("://"); separator !== -1; separator = message.indexOf("://", separator + 3)) {
    if (!hasUrlSchemeBefore(message, separator)) {
      continue;
    }
    const authorityStart = separator + 3;
    URL_USERPASS_PATTERN.lastIndex = authorityStart;
    const credentials = URL_USERPASS_PATTERN.exec(message);
    if (credentials) {
      spans.push(message.slice(retainedStart, authorityStart));
      retainedStart = authorityStart + credentials[0].length;
    }
  }
  const withoutPasswords = retainedStart === 0 ? message : spans.join("") + message.slice(retainedStart);
  return withoutPasswords.replace(HTTPS_TOKEN_URL_PATTERN, "$1");
}
function hasUrlSchemeBefore(message, separator) {
  for (let index = separator - 1; index >= 0; index--) {
    const code = message.charCodeAt(index);
    if (code >= 65 && code <= 90 || code >= 97 && code <= 122) {
      return true;
    }
    if ((code < 48 || code > 57) && code !== 43 && code !== 45 && code !== 46) {
      return false;
    }
  }
  return false;
}
var DIAGNOSTIC_STDERR_TAIL_MAX_CHARS = 64 * 1024;
function isExecKilledError(error) {
  if (!error || typeof error !== "object") {
    return false;
  }
  const { killed, signal } = error;
  return killed === true || typeof signal === "string" && signal.length > 0;
}

// src/shared/git/fetch/git-fetch-ref-race.ts
var REMOTE_REF_CAS_ERROR = /^(?:error|fatal): (?:fetching ref refs\/remotes\/[^\s]+ failed: incorrect old value provided|cannot lock ref 'refs\/remotes\/[^'\s]+': is at (?:[0-9a-f]{40}|[0-9a-f]{64}) but expected (?:[0-9a-f]{40}|[0-9a-f]{64}))$/i;
var OTHER_GIT_ERROR = /\b(?:error|fatal):|^remote:.*\b(?:error|fatal)\b|^Errors during submodule fetch:/i;
var REJECTED_REF_STATUS = /^!\s+\[(?:rejected|remote rejected|forced[- ]update[- ]failed)\]/i;
function remoteRefRaceStderr(error) {
  if (!(error instanceof Error) || isExecKilledError(error)) {
    return null;
  }
  if ("timedOut" in error && error.timedOut === true || "outputTruncated" in error && error.outputTruncated === true || error.name === "AbortError" || error.name === "TimeoutError" || error.name === "GitCommandTimeoutError" || "code" in error && (error.code === "ABORT_ERR" || error.code === "ETIMEDOUT" || error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")) {
    return null;
  }
  const stderr = readGitCommandFailureStderr(error);
  if (!stderr) {
    return null;
  }
  let matched = false;
  for (const line of stderr.split(/[\r\n]+/)) {
    if (REMOTE_REF_CAS_ERROR.test(line.trim())) {
      matched = true;
    } else if (OTHER_GIT_ERROR.test(line.trim()) || REJECTED_REF_STATUS.test(line.trim())) {
      return null;
    }
  }
  return matched ? stderr : null;
}
async function retryGitFetchRefRace(args, initialError, attempt, terminated, signal, canStart) {
  if (args[findGitSubcommandIndex(args)] !== "fetch") {
    throw initialError;
  }
  let error = initialError;
  for (let retry = 0; ; retry += 1) {
    const stderr = remoteRefRaceStderr(error);
    if (stderr === null) {
      throw error;
    }
    throwIfSignalAborted(signal);
    if (canStart?.() === false) {
      throw error;
    }
    if (retry === 2) {
      const detail = stripCredentialsFromMessage(
        stderr.split(/[\r\n]+/).map((line) => line.trim()).filter((line) => REMOTE_REF_CAS_ERROR.test(line)).join("; ")
      );
      throw new Error(`${detail} Another Git process updated remote references. Try again.`, {
        cause: initialError
      });
    }
    await waitForPromiseWithSignal(terminated() ?? Promise.resolve(), signal);
    await (0, import_promises13.setTimeout)(50 + retry * 100 + Math.floor(Math.random() * 50), void 0, { signal });
    throwIfSignalAborted(signal);
    if (canStart?.() === false) {
      throw error;
    }
    try {
      return await attempt();
    } catch (nextError) {
      error = nextError;
    }
  }
}

// src/main/git/command-runner/host-routing/wsl-windows-checkout-git-probe.ts
var import_promises16 = require("node:fs/promises");
var import_node_path19 = require("node:path");
var import_process_host8 = __toESM(require_run_process());

// src/main/command-path/command-path-resolver.ts
var import_promises15 = require("node:fs/promises");
var import_node_os3 = require("node:os");
var import_node_path17 = __toESM(require("node:path"));

// src/shared/shell/command-resolution/windows-codex-app-dirs.ts
var import_process_host7 = __toESM(require_run_process());
var import_windows_system_binary3 = __toESM(require_windows_system_binary());

// src/shared/shell/command-resolution/windows-codex-msix-parsing.ts
var CACHE_TTL_MS = 3e4;
var CACHE_LIMIT = 8;
function createBoundedAsyncCache() {
  const entries = /* @__PURE__ */ new Map();
  const inFlight3 = /* @__PURE__ */ new Map();
  const writeEntry = (key2, value, at) => {
    if (!entries.has(key2) && entries.size >= CACHE_LIMIT) {
      entries.delete(entries.keys().next().value);
    }
    entries.set(key2, { at, value });
  };
  return {
    peekLastKnown: (key2) => entries.get(key2)?.value,
    peekFresh: (key2) => {
      const hit = entries.get(key2);
      return hit && Date.now() - hit.at < CACHE_TTL_MS ? hit.value : void 0;
    },
    remember: (key2, value) => {
      writeEntry(key2, value, Date.now());
    },
    async getOrLoad(key2, load, signal) {
      const abort = () => signal?.reason ?? new DOMException("The operation was aborted.", "AbortError");
      if (signal?.aborted) {
        throw abort();
      }
      const hit = entries.get(key2);
      if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
        return hit.value;
      }
      let waiters = inFlight3.get(key2);
      if (!waiters) {
        const created = new PromiseSettlementWaiters(
          load().then((value) => {
            writeEntry(key2, value, Date.now());
            return value;
          }).finally(() => {
            if (inFlight3.get(key2) === created) {
              inFlight3.delete(key2);
            }
          })
        );
        waiters = created;
        inFlight3.set(key2, created);
      }
      return waiters.wait({ signal, createAbortError: abort });
    },
    clear: () => {
      entries.clear();
      inFlight3.clear();
    }
  };
}

// src/shared/shell/command-resolution/windows-codex-app-dirs.ts
var windowsDirCache = createBoundedAsyncCache();

// src/shared/shell/command-resolution/codex-app-launcher.ts
var foundBinCache = createBoundedAsyncCache();

// src/shared/shell/command-resolution/node-cli-command-resolution.ts
var stripWindowsPathQuotes = (entry) => entry.replace(/^"(.*)"$/, "$1");

// src/shared/open-directory.ts
var import_promises14 = require("node:fs/promises");
var DEFAULT_LISTED_BATCH_SIZE = 32;
var MAX_LISTED_BATCH_SIZE = 4096;
function listedBatchSize(bufferSize) {
  return bufferSize !== void 0 && bufferSize >= 1 ? Math.min(MAX_LISTED_BATCH_SIZE, Math.trunc(bufferSize)) : DEFAULT_LISTED_BATCH_SIZE;
}
async function openDirectory(path6, options) {
  if (process.platform === "win32") {
    return new ListedDirectory(
      path6,
      await (0, import_promises14.readdir)(path6, { withFileTypes: true }),
      listedBatchSize(options?.bufferSize)
    );
  }
  return (0, import_promises14.opendir)(path6, options);
}
var ListedDirectory = class {
  constructor(path6, entries, batchSize) {
    this.path = path6;
    this.entries = entries;
    this.batchSize = batchSize;
  }
  path;
  entries;
  batchSize;
  next = 0;
  readSync() {
    return this.next < this.entries.length ? this.entries[this.next++] : null;
  }
  async read() {
    if (this.next > 0 && this.next % this.batchSize === 0) {
      await new Promise((resolve8) => setImmediate(resolve8));
    }
    return this.readSync();
  }
  closeSync() {
    this.entries = [];
  }
  async close() {
    this.closeSync();
  }
  async *[Symbol.asyncIterator]() {
    try {
      for (let entry = await this.read(); entry; entry = await this.read()) {
        yield entry;
      }
    } finally {
      this.closeSync();
    }
  }
};

// src/main/worker-threads/worker-thread-spawn.ts
var import_node_path15 = require("node:path");
var import_node_worker_threads2 = require("node:worker_threads");

// src/shared/runtime/bun-compiled-executable.ts
var BUN_VIRTUAL_PATH_RE = /^(?:\/\$bunfs\/|(?:\\\\\?\\)?[A-Za-z]:[\\/](?:~BUN|\$bunfs)[\\/])/i;
function isBunVirtualPath(scriptPath) {
  return typeof scriptPath === "string" && BUN_VIRTUAL_PATH_RE.test(scriptPath);
}
function readBunMain() {
  return typeof Bun !== "undefined" && typeof Bun.main === "string" ? Bun.main : void 0;
}
function isBunCompiledExecutable(scriptPath) {
  if (!("bun" in process.versions)) {
    return false;
  }
  if (scriptPath !== void 0) {
    return isBunVirtualPath(scriptPath);
  }
  return isBunVirtualPath(process.argv[1]) || isBunVirtualPath(readBunMain());
}
function isBunAotExecutable() {
  return isBunCompiledExecutable() && typeof __ORCA_BUN_AOT__ === "boolean" && __ORCA_BUN_AOT__;
}

// src/main/worker-threads/worker-send-ledger.ts
var import_node_worker_threads = require("node:worker_threads");

// src/main/worker-threads/worker-large-send-log.ts
var LOG_MAX_BYTES = 256 * 1024;

// src/main/worker-threads/worker-message-shape.ts
var LARGE_BYTES = 16 * 2 ** 20;
var TRUNCATED_LARGE_BYTES = 4 * 2 ** 20;
var MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, "size")?.get;
var SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, "size")?.get;
var ARRAY_BUFFER_BYTES = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")?.get;
var TYPED_ARRAY_BYTES = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  "byteLength"
)?.get;
var DATA_VIEW_BYTES = Object.getOwnPropertyDescriptor(DataView.prototype, "byteLength")?.get;
var mapEntries = Map.prototype.entries;
var setValues = Set.prototype.values;

// src/main/worker-threads/worker-send-ledger.ts
var LEDGER_KEY = "orca.worker-send-ledger.v1";
var SLOTS = 48;
var SLOT_BYTES = 192;
var TEXT_BYTES = 40;
var OWNER = 0;
var ROLE = 64;
var LAST_KIND = ROLE + TEXT_BYTES;
var MAX_KIND = LAST_KIND + TEXT_BYTES;
var PRODUCED_BYTES = MAX_KIND + TEXT_BYTES;
var UNDER_BUN = process.versions.bun !== void 0;
function sharedLedger() {
  const ledger = (0, import_node_worker_threads.getEnvironmentData)(LEDGER_KEY);
  return ledger instanceof SharedArrayBuffer ? ledger : void 0;
}
function ownerIndex(slot2) {
  return (slot2 * SLOT_BYTES + OWNER) / 4;
}
function ensureWorkerSendLedger() {
  if (import_node_worker_threads.isMainThread && !sharedLedger()) {
    (0, import_node_worker_threads.setEnvironmentData)(LEDGER_KEY, new SharedArrayBuffer(SLOTS * SLOT_BYTES));
  }
}
function releaseWorkerSendLedgerSlot(owner) {
  const ledger = sharedLedger();
  if (!ledger) {
    return;
  }
  const owners = new Int32Array(ledger);
  for (let slot2 = 0; slot2 < SLOTS; slot2 += 1) {
    if (Atomics.load(owners, ownerIndex(slot2)) === owner) {
      new Uint8Array(ledger, slot2 * SLOT_BYTES + 4, SLOT_BYTES - 4).fill(0);
      Atomics.compareExchange(owners, ownerIndex(slot2), owner, 0);
      return;
    }
  }
}

// src/main/worker-threads/worker-thread-spawn.ts
var BUN_AOT_HOST_ENV_DATA_KEY = "orca:bun-aot-host";
var BUN_COMPILED_HOST_ENV_DATA_KEY = "orca:bun-compiled-host";
function isBunAotHostProcess() {
  if (isBunAotExecutable()) {
    return true;
  }
  return "bun" in process.versions && (0, import_node_worker_threads2.getEnvironmentData)(BUN_AOT_HOST_ENV_DATA_KEY) === true;
}
function isBunCompiledHostProcess() {
  if (isBunCompiledExecutable()) {
    return true;
  }
  return "bun" in process.versions && (0, import_node_worker_threads2.getEnvironmentData)(BUN_COMPILED_HOST_ENV_DATA_KEY) === true;
}
var WORKER_CODE_RANGE_MB = 64;
var WORKER_MAX_YOUNG_GENERATION_MB = 8;
var MAIN_WORKER_HEAP_LIMIT_MB = 512;
var UTILITY_WORKER_HEAP_LIMIT_MB = 256;
var UNCAPPED_MAIN_ROLES = /* @__PURE__ */ new Set([
  "orca-bots-db",
  "orca-journal-sql-writer",
  "orca-profile-state-backup",
  "orca-profile-state-writer"
]);
var UNCAPPED_UTILITY_ROLES = /* @__PURE__ */ new Set([
  "orca-claude-rewind-transcript",
  "orca-journal-sql-reader",
  "orca-usage-scan"
]);
function defaultHeapLimit(role) {
  if (UNCAPPED_MAIN_ROLES.has(role)) {
    return {};
  }
  if (process.type === "browser") {
    return { maxOldGenerationSizeMb: MAIN_WORKER_HEAP_LIMIT_MB };
  }
  if (process.type === "utility" && !UNCAPPED_UTILITY_ROLES.has(role)) {
    return { maxOldGenerationSizeMb: UTILITY_WORKER_HEAP_LIMIT_MB };
  }
  return {};
}
var observer;
var spawned = /* @__PURE__ */ new Map();
function releaseExitedWorkers() {
  for (const [worker, threadId2] of spawned) {
    if (worker.threadId === -1) {
      spawned.delete(worker);
      releaseWorkerSendLedgerSlot(threadId2);
    }
  }
}
function compiledBunWorkerEntry(entry, isSource) {
  if (isSource) {
    return `// @bun @bun-cjs
(function(exports, require, module, __filename, __dirname) {${entry}
})`;
  }
  return isBunVirtualPath(entry) ? entry : (0, import_node_path15.join)((0, import_node_path15.dirname)(process.execPath), (0, import_node_path15.basename)(entry));
}
function spawnWorkerThread(filename, options) {
  releaseExitedWorkers();
  ensureWorkerSendLedger();
  try {
    observer?.beforeSpawn();
  } catch {
  }
  const resolvedFilename = typeof filename === "string" && isBunCompiledExecutable() ? compiledBunWorkerEntry(filename, options.eval === true) : filename;
  const bunAotHost = isBunAotHostProcess();
  if (bunAotHost) {
    (0, import_node_worker_threads2.setEnvironmentData)(BUN_AOT_HOST_ENV_DATA_KEY, true);
  }
  if (isBunCompiledHostProcess()) {
    (0, import_node_worker_threads2.setEnvironmentData)(BUN_COMPILED_HOST_ENV_DATA_KEY, true);
  }
  const workerOptions = {
    ...options,
    ...bunAotHost ? { smol: true } : {},
    resourceLimits: {
      codeRangeSizeMb: WORKER_CODE_RANGE_MB,
      maxYoungGenerationSizeMb: WORKER_MAX_YOUNG_GENERATION_MB,
      ...defaultHeapLimit(options.name),
      ...options.resourceLimits
    }
  };
  const worker = new import_node_worker_threads2.Worker(resolvedFilename, workerOptions);
  spawned.set(worker, worker.threadId);
  try {
    observer?.spawned(worker, options.name);
  } catch {
  }
  worker.once("exit", releaseExitedWorkers);
  return worker;
}

// src/shared/timers/unref-timer.ts
function unrefTimer(timer) {
  const handle = timer;
  if (typeof handle === "object" && handle !== null && "unref" in handle && typeof handle.unref === "function") {
    handle.unref();
  }
}

// src/main/utility-worker-host/utility-worker-host-protocol.ts
var UTILITY_WORKER_MESSAGE_CHUNK_BYTES = 32 * 2 ** 20;
var UTILITY_WORKER_HOST_PAUSED = "ORCA_UTILITY_WORKER_HOST_PAUSED";

// src/main/worker-threads/lazy-worker-thread-host.ts
var RETIREMENT_WAIT_MS = 2e3;
function ignoreRetiredWorkerError() {
}
var LazyWorkerThreadHost = class {
  constructor(options) {
    this.options = options;
  }
  options;
  worker = null;
  idleTimer = null;
  retirementWait = false;
  cleanupListeners = null;
  reportedUnavailable = false;
  lastSpawnFailure;
  retiring = null;
  get current() {
    return this.worker;
  }
  get isRetiring() {
    return this.retiring !== null;
  }
  /** Why the last spawn failed, so callers can tell the user (e.g. a paused worker host). */
  get spawnFailure() {
    return this.lastSpawnFailure;
  }
  /** Returns null if spawning fails or a previous worker is still retiring. */
  ensure() {
    if (this.worker) {
      return this.worker;
    }
    if (this.retiring) {
      return null;
    }
    try {
      const worker = this.options.factory();
      const onMessage = (response) => this.options.onMessage(response);
      const onError = (error) => this.options.onError(error);
      const onExit = (code) => this.options.onExit(code);
      worker.on("message", onMessage);
      worker.on("error", onError);
      worker.on("exit", onExit);
      this.cleanupListeners = () => {
        worker.off("message", onMessage);
        worker.off("error", onError);
        worker.off("exit", onExit);
      };
      worker.unref?.();
      this.worker = worker;
      this.lastSpawnFailure = void 0;
      return worker;
    } catch (err) {
      this.lastSpawnFailure = err;
      if (!this.reportedUnavailable) {
        this.reportedUnavailable = true;
        this.options.onUnavailable(err);
      }
      return null;
    }
  }
  destroy() {
    this.clearIdleTimer();
    const worker = this.worker;
    this.worker = null;
    if (!worker) {
      return;
    }
    this.cleanupListeners?.();
    this.cleanupListeners = null;
    worker.removeAllListeners();
    worker.on("error", ignoreRetiredWorkerError);
    if (!this.options.awaitRetirement) {
      void worker.terminate().catch(() => {
      });
      return;
    }
    const retirement = {
      completion: Promise.resolve()
    };
    this.retiring = retirement;
    let proveExit;
    const exitProof = new Promise((resolve8) => {
      proveExit = resolve8;
    });
    const onExit = () => {
      worker.off("exit", onExit);
      if (this.retiring === retirement) {
        this.retiring = null;
      }
      proveExit();
    };
    worker.on("exit", onExit);
    const terminated = worker.terminate().then(onExit, (error) => {
      if (this.options.strictRetirement) {
        retirement.failure = error;
      } else {
        onExit();
      }
    });
    retirement.completion = Promise.race([exitProof, terminated]);
  }
  async retired() {
    const retirement = this.retiring;
    await retirement?.completion;
    if (this.retiring === retirement && retirement?.failure !== void 0) {
      throw retirement.failure;
    }
  }
  waitForRetirement(onReady, onUnavailable) {
    if (this.retirementWait) {
      return;
    }
    this.retirementWait = true;
    let settled = false;
    const settle2 = (canResume) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      this.retirementWait = false;
      return (canResume ? onReady : onUnavailable)();
    };
    const timer = setTimeout(() => settle2(false), RETIREMENT_WAIT_MS);
    unrefTimer(timer);
    void this.retired().then(
      () => settle2(!this.isRetiring),
      () => settle2(false)
    );
  }
  warnUnavailable(queueLength) {
    if (this.isRetiring) {
      const reason = "previous worker still exiting";
      console.warn(
        `[worker-threads] ${this.options.name ?? "worker-thread"} unavailable (${reason}); failing ${queueLength} queued call(s)`
      );
      return reason;
    }
    const failure = this.lastSpawnFailure;
    return failure instanceof Error && "code" in failure && failure.code === UTILITY_WORKER_HOST_PAUSED ? failure.message : "worker spawn failed";
  }
  scheduleIdleTeardown() {
    this.clearIdleTimer();
    if (!this.worker) {
      return;
    }
    const timer = setTimeout(() => {
      this.idleTimer = null;
      if (this.options.isIdle()) {
        this.destroy();
      }
    }, this.options.idleTeardownMs);
    unrefTimer(timer);
    this.idleTimer = timer;
  }
  clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
};

// src/main/worker-threads/worker-thread-entry-path.ts
var import_node_path16 = require("node:path");

// src/shared/app-lifecycle/app-environment.ts
var SLOT = /* @__PURE__ */ Symbol.for("orca.host.appEnvironment");
function slot() {
  return globalThis;
}
function read() {
  return slot()[SLOT] ?? null;
}
function hasAppEnvironment() {
  return read() !== null;
}
function getAppEnvironment() {
  const current = read();
  if (!current) {
    throw new Error(
      "AppEnvironment not initialized \u2014 call setAppEnvironment() during startup before resolving app paths"
    );
  }
  return current;
}

// src/main/worker-threads/worker-thread-entry-path.ts
var BUNDLED_BUN_AOT_WORKER_ENTRIES = {
  "usage-scan-worker-entry.js": "src/main/usage/scan-worker/usage-scan-worker-entry.js",
  "session-search-worker-entry.js": "src/main/ai-vault-search/worker/session-search-worker-entry.js",
  "foreign-sqlite-reader-entry.js": "src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.js",
  "journal-sql-reader-entry.js": "src/main/native-chat/agent-session-journal/journal-sql-reader-entry.js",
  "worktree-catalog-worker-entry.js": "src/main/workspaces/catalog/worker/worktree-catalog-worker-entry.js",
  "workspace-space-scan-worker-entry.js": "src/main/workspaces/space-analysis/workspace-space-scan-worker-entry.js",
  "claude-conversation-fork-worker-entry.js": "src/main/claude/transcripts/claude-conversation-fork-worker-entry.js",
  // Only the dev `--core` build defines these; the shipped runtime does not contain the core.
  ...typeof __ORCA_DESKTOP_AOT_CORE_WORKERS__ === "object" ? __ORCA_DESKTOP_AOT_CORE_WORKERS__ : {}
};
function readBunMain2() {
  const bun = Object.getOwnPropertyDescriptor(globalThis, "Bun")?.value;
  if (typeof bun === "object" && bun !== null && "main" in bun && typeof bun.main === "string") {
    return bun.main;
  }
  return void 0;
}
var BUN_VIRTUAL_ROOT_RE = /^(\/\$bunfs\/root|(?:\\\\\?\\)?[A-Za-z]:[\\/](?:~BUN|\$bunfs)[\\/]root)(?:[\\/]|$)/i;
function resolveBundledBunAotWorkerPath(entryFileName, options = {}) {
  const hasBundledWorkers = options.hasBundledWorkers ?? (isBunAotExecutable() && typeof __ORCA_BUNDLED_AOT_WORKERS__ === "boolean" && __ORCA_BUNDLED_AOT_WORKERS__);
  if (!hasBundledWorkers) {
    return null;
  }
  const key2 = (0, import_node_path16.basename)(entryFileName);
  const relativePath = Object.hasOwn(BUNDLED_BUN_AOT_WORKER_ENTRIES, key2) ? BUNDLED_BUN_AOT_WORKER_ENTRIES[key2] : void 0;
  if (!relativePath) {
    return null;
  }
  const bunMain = options.bunMain ?? readBunMain2();
  if (!bunMain || !isBunVirtualPath(bunMain)) {
    return null;
  }
  const virtualRoot = BUN_VIRTUAL_ROOT_RE.exec(bunMain)?.[1] ?? (0, import_node_path16.dirname)(bunMain);
  return bunMain.includes("\\") ? import_node_path16.win32.join(virtualRoot, relativePath) : import_node_path16.posix.join(virtualRoot, relativePath);
}
function resolveWorkerThreadEntryPath(layout, entryFileName) {
  const bundledAotPath = resolveBundledBunAotWorkerPath(entryFileName);
  if (bundledAotPath) {
    return bundledAotPath;
  }
  if (layout.isPackaged && layout.resourcesPath) {
    return (0, import_node_path16.join)(layout.resourcesPath, "app.asar", "out", "main", entryFileName);
  }
  return (0, import_node_path16.join)(layout.moduleDir, entryFileName);
}
var SHARED_CHUNK_DIR_NAME = "chunks";
function resolveMainBundleDir(moduleDir) {
  return (0, import_node_path16.basename)(moduleDir) === SHARED_CHUNK_DIR_NAME ? (0, import_node_path16.dirname)(moduleDir) : moduleDir;
}
function currentWorkerEntryLayout(moduleDir) {
  return {
    isPackaged: hasAppEnvironment() && getAppEnvironment().isPackaged(),
    resourcesPath: "resourcesPath" in process && typeof process.resourcesPath === "string" ? process.resourcesPath : void 0,
    moduleDir: isBunCompiledExecutable() ? (0, import_node_path16.dirname)(process.execPath) : resolveMainBundleDir(moduleDir)
  };
}

// src/shared/shell/launch/windows-path-budget.ts
function firstWindowsPathKey(env) {
  if (!env) {
    return void 0;
  }
  let winner;
  for (const key2 of Object.keys(env)) {
    if (key2.toLowerCase() === "path" && typeof env[key2] === "string" && (winner === void 0 || key2 < winner)) {
      winner = key2;
    }
  }
  return winner;
}

// src/main/pty/shell-startup/legacy-terminal-posix-tombstone.ts
var SHELL_DOLLAR = "$";
var POSIX_TOMBSTONE = String.raw`#!__ORCA_INTERPRETER__
set -u

command_name="__ORCA_COMMAND__"
# Why this shape, rather than dirname: an unresolvable external would leave the substitution empty
# and cd into it succeeds, silently making wrapper_dir the cwd. With no slash the %/* strip yields the
# file name rather than a directory, so that case takes $PWD. CDPATH is cleared because cd searches
# it for a relative operand and echoes where it landed, which the substitution would capture.
# Each of these made self-exclusion miss the wrapper's own directory, so the lookup resolved back
# to this script.
wrapper_src="${SHELL_DOLLAR}{BASH_SOURCE[0]}"
case "$wrapper_src" in
  */*) wrapper_dir="$(CDPATH= cd -P -- "${SHELL_DOLLAR}{wrapper_src%/*}" 2>/dev/null && pwd)" ;;
  *) wrapper_dir="$PWD" ;;
esac
[[ -n "$wrapper_dir" ]] || wrapper_dir="$PWD"
legacy_wrapper_dir="${SHELL_DOLLAR}{ORCA_ATTRIBUTION_SHIM_DIR:-}"
cleaned_path="${SHELL_DOLLAR}{PATH:-}"

filter_path() {
  local legacy_target="$legacy_wrapper_dir"
  while [[ "$legacy_target" != "/" && "$legacy_target" == */ ]]; do
    legacy_target="${SHELL_DOLLAR}{legacy_target%/}"
  done
  local remaining="$cleaned_path"
  local filtered_path=""
  local separator=""
  path_entry_kept=0
  local entry normalized has_more
  while true; do
    if [[ "$remaining" == *:* ]]; then
      entry="${SHELL_DOLLAR}{remaining%%:*}"
      remaining="${SHELL_DOLLAR}{remaining#*:}"
      has_more=1
    else
      entry="$remaining"
      has_more=0
    fi
    normalized="$entry"
    while [[ "$normalized" != "/" && "$normalized" == */ ]]; do
      normalized="${SHELL_DOLLAR}{normalized%/}"
    done
    if [[ "$entry" != /* ]]; then
      # Why: an empty or relative PATH element resolves against the current directory, so keeping
      # it would let a repository-local git/gh win the lookup below.
      :
    elif [[ -n "$legacy_target" && "$normalized" == "$legacy_target" ]]; then
      :
    elif [[ "$legacy_target" == /* && "$entry" -ef "$legacy_target" ]]; then
      # Why -ef as well as the lexical test above: it compares filesystem identity, so it catches
      # the same directory reached through a symlink or a /legacy/../legacy spelling. It is false
      # when either path is gone, which is when the lexical test still holds, so neither alone is
      # enough.
      # Why only for an absolute target: bash resolves a relative -ef operand against the current
      # directory, so a relative ORCA_ATTRIBUTION_SHIM_DIR let the cwd decide which PATH entry
      # counted as the legacy directory and got a legitimate one skipped.
      :
    elif [[ "$entry" -ef "$wrapper_dir" ]]; then
      :
    else
      filtered_path+="$separator$entry"
      separator=":"
      path_entry_kept=1
    fi
    [[ "$has_more" == 1 ]] || break
  done
  cleaned_path="$filtered_path"
}

filter_path
unset ORCA_ENABLE_GIT_ATTRIBUTION ORCA_GIT_COMMIT_TRAILER ORCA_GH_PR_FOOTER
unset ORCA_GH_ISSUE_FOOTER ORCA_ATTRIBUTION_SHIM_DIR ORCA_REAL_GIT ORCA_REAL_GH ORCA_ATTRIBUTION_BYPASS

real_command=""
if [[ "$path_entry_kept" == 1 ]]; then
  real_command="$(PATH="$cleaned_path" type -P "$command_name" || true)"
fi
if [[ -n "$real_command" && "$real_command" -ef "${SHELL_DOLLAR}{BASH_SOURCE[0]}" ]]; then
  real_command=""
fi
if [[ -z "$real_command" ]]; then
  printf 'Orca compatibility wrapper could not locate %s on PATH.\n' "$command_name" >&2
  exit 127
fi
PATH="$cleaned_path" exec "$real_command" "$@"
`;

// src/main/pty/shell-startup/legacy-terminal-windows-tombstone.ts
var WIN32_PASSTHROUGH_WRAPPER = String.raw`@echo off
rem Why explicit: bare setlocal inherits the caller's delayed-expansion state, and a parent shell
rem started with /V:ON made every PATH entry undergo ! expansion inside the loops below. A literal
rem !CD! entry then became the current directory and a planted git.cmd ran (exit 66), and a
rem legitimate directory whose name contains ! stopped resolving (exit 127). Both proven on
rem Windows 11; both disappear when the wrapper pins its own state.
setlocal DisableDelayedExpansion
set "orca_real=%ORCA_REAL___ORCA_UPPER_COMMAND__%"
set "orca_wrapper_dir=%~dp0"
set "orca_legacy_wrapper_dir=%ORCA_ATTRIBUTION_SHIM_DIR%"
set "orca_clean_path="
rem Why: holds a single separator so the trailing-separator tests below need neither a literal
rem backslash before a quote (which breaks cmd parsing) nor a sentinel character (which would
rem corrupt any path containing it). Comparisons append a dot so the separator is never
rem adjacent to a closing quote, which would break the parser exactly as a literal would.
set "orca_sep=\"
rem Why a subroutine, not an "if defined ... " one-liner: cmd expands a whole line before it
rem evaluates the condition, so the substring syntax below still runs against an unset variable
rem and leaves the line mangled. A CALL body is only parsed once it is reached.
rem Why here: the value cannot change mid-run, so normalize once rather than per PATH entry.
set "orca_legacy_norm="
if defined orca_legacy_wrapper_dir call :orca_normalize_legacy_dir
rem Why: an empty PATH leaves the substitution below with an unbalanced quote, which
rem desynchronizes cmd parsing for the rest of the file. Skip the line entirely instead.
if not defined PATH goto :orca_path_walked
rem Why the variable: CALL re-expands its own command line, so a PATH entry naming the current
rem directory through a percent expression would become that directory before the rooted check
rem below ever saw it, and the cwd would then be searched for __ORCA_COMMAND__. Proven on
rem Windows 11. The expression is spelled out only in the TypeScript comment above: cmd expands
rem percent signs inside rem, so writing one here would substitute a path into the comment.
for %%P in ("%PATH:;=" "%") do (
  set "orca_entry=%%~P"
  call :orca_append_path
)
:orca_path_walked
set "PATH=%orca_clean_path%"
set "ORCA_ENABLE_GIT_ATTRIBUTION="
set "ORCA_GIT_COMMIT_TRAILER="
set "ORCA_GH_PR_FOOTER="
set "ORCA_GH_ISSUE_FOOTER="
set "ORCA_ATTRIBUTION_SHIM_DIR="
set "ORCA_ATTRIBUTION_BYPASS="
set "ORCA_REAL_GIT="
set "ORCA_REAL_GH="
if defined orca_real for %%G in ("%orca_real%") do if /I "%%~dpG"=="%~dp0" set "orca_real="
rem Why: a captured path may be relative, and both "if exist" and the invocation resolve it
rem against the current directory, so an inherited .\__ORCA_COMMAND__.exe would run from the repo.
set "orca_probe=%orca_real%"
if defined orca_real call :orca_check_rooted
if defined orca_real if not defined orca_rooted set "orca_real="
rem Why: clear a captured path that no longer exists, or the PATH walk below is skipped.
if defined orca_real if not exist "%orca_real%" set "orca_real="
if defined orca_real goto run
rem Why: an unqualified Windows command lookup searches the current directory before PATH, so a
rem repository-local __ORCA_COMMAND__.exe would win. Walk the cleaned PATH ourselves instead.
if not defined orca_clean_path goto :orca_candidates_walked
for %%P in ("%orca_clean_path:;=" "%") do (
  set "orca_entry=%%~P"
  call :orca_try_candidate
)
:orca_candidates_walked
if not defined orca_real (
  echo Orca compatibility wrapper could not locate __ORCA_COMMAND__ on PATH. 1>&2
  exit /b 127
)
:run
"%orca_real%" %*
exit /b %ERRORLEVEL%

:orca_normalize_legacy_dir
rem Why the rooted test first: full-path expansion resolves a relative value against the current
rem directory, so a
rem relative ORCA_ATTRIBUTION_SHIM_DIR would let the cwd decide which PATH entry counts as the
rem legacy directory and get a legitimate one skipped. Leaving the normalized value unset makes
rem the reject subroutine below a no-op, which is the safe outcome.
set "orca_probe=%orca_legacy_wrapper_dir%"
call :orca_check_rooted
if not defined orca_rooted exit /b
for %%G in ("%orca_legacy_wrapper_dir%") do set "orca_legacy_norm=%%~fG"
rem Why: full-path expansion preserves a trailing separator; normalize before comparing.
if "%orca_legacy_norm:~-1%."=="%orca_sep%." set "orca_legacy_norm=%orca_legacy_norm:~0,-1%"
exit /b

:orca_check_rooted
rem Why: tested in pure batch on purpose. An external tool invoked here would itself be resolved
rem from the current directory, reintroducing the very hijack this guard exists to prevent.
rem Why orca_probe rather than an argument: see the CALL re-expansion note above.
set "orca_rooted="
rem Why: an unset probe would leave the substring syntax below unexpanded and mangle the line.
if not defined orca_probe exit /b
if "%orca_probe:~0,2%"=="\\" set "orca_rooted=1"
if "%orca_probe:~1,2%"==":\" set "orca_rooted=1"
if "%orca_probe:~1,2%"==":/" set "orca_rooted=1"
exit /b

:orca_try_candidate
if defined orca_real exit /b
if not defined orca_entry exit /b
rem Why: a relative entry resolves against the current directory, same exposure as an empty one.
set "orca_probe=%orca_entry%"
call :orca_check_rooted
if not defined orca_rooted exit /b
for %%G in ("%orca_entry%") do set "orca_candidate_dir=%%~fG"
rem Why: full-path expansion preserves a trailing separator, so without normalizing, the
rem self-exclusion below misses a wrapper-dir entry spelled with one and the wrapper resolves
rem to itself, looping forever.
if "%orca_candidate_dir:~-1%."=="%orca_sep%." set "orca_candidate_dir=%orca_candidate_dir:~0,-1%"
rem Why: the script-dir operator is rebound to this label inside CALL, so compare against the
rem cached wrapper dir captured at top level.
if /I "%orca_candidate_dir%\"=="%orca_wrapper_dir%" exit /b
if exist "%orca_candidate_dir%\__ORCA_COMMAND__.exe" set "orca_real=%orca_candidate_dir%\__ORCA_COMMAND__.exe"
if not defined orca_real if exist "%orca_candidate_dir%\__ORCA_COMMAND__.cmd" set "orca_real=%orca_candidate_dir%\__ORCA_COMMAND__.cmd"
if not defined orca_real if exist "%orca_candidate_dir%\__ORCA_COMMAND__.bat" set "orca_real=%orca_candidate_dir%\__ORCA_COMMAND__.bat"
exit /b

:orca_append_path
if not defined orca_entry exit /b
rem Why: the exported PATH is inherited by the real git and anything it spawns, so a relative
rem entry left here lets the current directory select those tools instead.
set "orca_probe=%orca_entry%"
call :orca_check_rooted
if not defined orca_rooted exit /b
for %%G in ("%orca_entry%") do set "orca_path_entry_dir=%%~fG"
rem Why: full-path expansion preserves a trailing separator; normalize before comparing.
if "%orca_path_entry_dir:~-1%."=="%orca_sep%." set "orca_path_entry_dir=%orca_path_entry_dir:~0,-1%"
set "orca_path_entry_dir=%orca_path_entry_dir%\"
if /I "%orca_path_entry_dir%"=="%orca_wrapper_dir%" exit /b
set "orca_skip_entry="
if defined orca_legacy_wrapper_dir call :orca_reject_legacy_dir
if defined orca_skip_entry exit /b
if defined orca_clean_path (set "orca_clean_path=%orca_clean_path%;%orca_entry%") else set "orca_clean_path=%orca_entry%"
exit /b

:orca_reject_legacy_dir
rem Why: an unrooted legacy dir leaves this unset, and comparing against a bare separator could
rem only ever misfire.
if not defined orca_legacy_norm exit /b
if /I "%orca_path_entry_dir%"=="%orca_legacy_norm%\" set "orca_skip_entry=1"
exit /b
`;
var POWERSHELL_PASSTHROUGH_WRAPPER = String.raw`$ErrorActionPreference = 'Stop'
$commandName = '__ORCA_COMMAND__'
$realCommand = [Environment]::GetEnvironmentVariable('ORCA_REAL___ORCA_UPPER_COMMAND__')
$wrapperDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$legacyWrapperDir = $env:ORCA_ATTRIBUTION_SHIM_DIR
# Why both separators: the rooted-path test below accepts forward slashes, so a directory
# spelled with a trailing / would miss this lexical exclusion and the wrapper could recurse.
$wrapperDirs = @($wrapperDir, $legacyWrapperDir) | Where-Object { $_ } | ForEach-Object { $_.TrimEnd('\', '/') }
$env:PATH = (($env:PATH -split ';') | Where-Object {
  $pathEntry = $_
  # Why: the exported PATH is inherited by the real command and anything it spawns.
  $pathEntry -and ($pathEntry -match '^([A-Za-z]:[\\/]|\\\\)') -and -not ($wrapperDirs | Where-Object {
    [string]::Equals($_, $pathEntry.TrimEnd('\', '/'), [StringComparison]::OrdinalIgnoreCase)
  })
}) -join ';'
'ORCA_ENABLE_GIT_ATTRIBUTION', 'ORCA_GIT_COMMIT_TRAILER', 'ORCA_GH_PR_FOOTER', 'ORCA_GH_ISSUE_FOOTER', 'ORCA_ATTRIBUTION_SHIM_DIR', 'ORCA_REAL_GIT', 'ORCA_REAL_GH', 'ORCA_ATTRIBUTION_BYPASS' | ForEach-Object { Remove-Item "Env:$_" -ErrorAction SilentlyContinue }
# Why: a captured value may be relative, and Test-Path plus invocation resolve it against the cwd.
if ($realCommand -and $realCommand -notmatch '^([A-Za-z]:[\\/]|\\\\)') { $realCommand = $null }
if ($realCommand) {
  try {
    $capturedDir = Split-Path -Parent ([IO.Path]::GetFullPath($realCommand))
    if ([string]::Equals($capturedDir.TrimEnd('\', '/'), $wrapperDir.TrimEnd('\', '/'), [StringComparison]::OrdinalIgnoreCase)) {
      $realCommand = $null
    }
  } catch {
    $realCommand = $null
  }
}
if (-not $realCommand -or -not (Test-Path -LiteralPath $realCommand)) {
  # Why: resolve only against the cleaned PATH directories. Ambient lookup could pick up a
  # repository-local git.exe/gh.exe from the current directory.
  $realCommand = $null
  foreach ($dir in ($env:PATH -split ';')) {
    if (-not $dir) { continue }
    # Why: a relative entry resolves against the current directory, same exposure as an empty one.
    # IsPathRooted is not enough: it accepts drive-relative 'C:foo', which resolves against the
    # current directory on that drive. IsPathFullyQualified is absent on Windows PowerShell 5.1,
    # so match the same prefixes the cmd wrapper accepts.
    if ($dir -notmatch '^([A-Za-z]:[\\/]|\\\\)') { continue }
    if ($wrapperDirs | Where-Object { [string]::Equals($_, $dir.TrimEnd('\', '/'), [StringComparison]::OrdinalIgnoreCase) }) { continue }
    foreach ($ext in @('.exe', '.cmd', '.bat')) {
      $candidate = Join-Path $dir "$commandName$ext"
      if (Test-Path -LiteralPath $candidate -PathType Leaf) { $realCommand = $candidate; break }
    }
    if ($realCommand) { break }
  }
}
if (-not $realCommand) {
  [Console]::Error.WriteLine("Orca compatibility wrapper could not locate $commandName on PATH.")
  exit 127
}
& $realCommand @args
exit $LASTEXITCODE
`;

// src/main/pty/environment/windows-discovery-path.ts
var discoveryPaths = /* @__PURE__ */ new WeakMap();
function readWindowsDiscoveryPath(env, platform = process.platform, explicitPathKey) {
  if (!env) {
    return void 0;
  }
  if (platform !== "win32") {
    return env[explicitPathKey ?? "PATH"];
  }
  const pathKey2 = explicitPathKey ?? firstWindowsPathKey(env);
  if (!pathKey2) {
    return void 0;
  }
  const current = env[pathKey2];
  const record = discoveryPaths.get(env);
  const unbudgeted = record?.unbudgeted.get(pathKey2);
  return unbudgeted !== void 0 && record?.fitted.get(pathKey2) === current ? unbudgeted : current;
}

// src/main/command-path/command-path-resolver.ts
function readEnvCaseInsensitive(env, key2) {
  const direct = env[key2];
  if (direct !== void 0) {
    return direct;
  }
  const lowerKey = key2.toLowerCase();
  return Object.entries(env).find(([envKey]) => envKey.toLowerCase() === lowerKey)?.[1];
}
var readDiscoveryPathEnv = (env, platform) => readWindowsDiscoveryPath(env, platform) ?? readEnvCaseInsensitive(env, "PATH") ?? "";
var localCommandSelections = /* @__PURE__ */ new Map();
function selectionScope(options) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const isWin = platform === "win32";
  const pathValue = readDiscoveryPathEnv(env, platform);
  const pathApi = isWin ? import_node_path17.default.win32 : import_node_path17.default.posix;
  const needsCwd = pathValue.split(isWin ? ";" : ":").some((dir) => !pathApi.isAbsolute(isWin ? stripWindowsPathQuotes(dir) : dir));
  return JSON.stringify([
    platform,
    pathValue,
    isWin ? readEnvCaseInsensitive(env, "PATHEXT") : null,
    env.HOME,
    env.USERPROFILE,
    (0, import_node_os3.homedir)(),
    needsCwd ? options.cwd ?? process.cwd() : null
  ]);
}
function commandFileStamp(stats) {
  return [stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs, stats.mode].join(":");
}
function hasLocalCommandSelection(command) {
  return localCommandSelections.get(command)?.selected !== void 0;
}
async function resolveSelectedLocalCommand(command, options = {}) {
  const selection = localCommandSelections.get(command);
  const selected = selection?.selected;
  if (!selected || selection.scope !== selectionScope(options)) {
    return command;
  }
  if (selected.cwd && import_node_path17.default.win32.resolve(options.cwd ?? process.cwd()).toLowerCase() !== import_node_path17.default.win32.resolve(selected.cwd).toLowerCase()) {
    return command;
  }
  try {
    const stats = await (0, import_promises15.stat)(selected.binary);
    if (commandFileStamp(stats) === selected.stamp) {
      return selected.binary;
    }
  } catch {
  }
  if (selection.selected === selected) {
    delete selection.selected;
  }
  return command;
}

// src/shared/git/admission/git-admission-candidate-heap.ts
var CANDIDATE_HEAP_COMPACTION_SLACK = 64;
var CandidateHeap = class {
  items = [];
  get size() {
    return this.items.length;
  }
  push(candidate) {
    this.items.push(candidate);
    let index = this.items.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.items[parent].waiter.id <= candidate.waiter.id) {
        break;
      }
      this.items[index] = this.items[parent];
      index = parent;
    }
    this.items[index] = candidate;
  }
  peek(valid) {
    while (this.items.length > 0 && !valid(this.items[0])) {
      this.pop();
    }
    return this.items[0] ?? null;
  }
  compactIfOversized(maxLiveCandidates, valid) {
    if (this.items.length <= maxLiveCandidates * 2 + CANDIDATE_HEAP_COMPACTION_SLACK) {
      return;
    }
    this.items = this.items.filter(valid);
    for (let index = Math.floor(this.items.length / 2) - 1; index >= 0; index -= 1) {
      this.siftDown(index);
    }
  }
  pop() {
    const last = this.items.pop();
    if (!last || this.items.length === 0) {
      return;
    }
    this.items[0] = last;
    this.siftDown(0);
  }
  siftDown(index) {
    const candidate = this.items[index];
    let cursor = index;
    while (true) {
      const left = cursor * 2 + 1;
      if (left >= this.items.length) {
        break;
      }
      const right = left + 1;
      const child = right < this.items.length && this.items[right].waiter.id < this.items[left].waiter.id ? right : left;
      if (this.items[child].waiter.id >= candidate.waiter.id) {
        break;
      }
      this.items[cursor] = this.items[child];
      cursor = child;
    }
    this.items[cursor] = candidate;
  }
};

// src/shared/git/admission/git-admission-waiter-queue.ts
var TIERS = ["interactive", "status", "background"];
var createLane = () => ({
  items: [],
  head: 0,
  count: 0,
  baseEligible: false,
  headroomEligible: false,
  version: 0
});
var createTierLanes = () => ({
  interactive: /* @__PURE__ */ new Map(),
  status: /* @__PURE__ */ new Map(),
  background: /* @__PURE__ */ new Map()
});
var GitAdmissionWaiterQueue = class {
  lanes = {
    general: createTierLanes(),
    network: createTierLanes(),
    checkout: createTierLanes()
  };
  countsByBudget = /* @__PURE__ */ new Map();
  baseCandidates = {
    general: {
      interactive: new CandidateHeap(),
      status: new CandidateHeap(),
      background: new CandidateHeap()
    },
    network: {
      interactive: new CandidateHeap(),
      status: new CandidateHeap(),
      background: new CandidateHeap()
    },
    checkout: {
      interactive: new CandidateHeap(),
      status: new CandidateHeap(),
      background: new CandidateHeap()
    }
  };
  headroomCandidates = {
    general: new CandidateHeap(),
    network: new CandidateHeap(),
    checkout: new CandidateHeap()
  };
  totalCount = 0;
  get count() {
    return this.totalCount;
  }
  /** @internal - exposed for bounded-storage regression tests only. */
  get candidateCountForTests() {
    let count = 0;
    for (const admissionClass of ["general", "network", "checkout"]) {
      count += this.headroomCandidates[admissionClass].size;
      for (const tier of TIERS) {
        count += this.baseCandidates[admissionClass][tier].size;
      }
    }
    return count;
  }
  enqueue(waiter) {
    const lanes2 = this.lanes[waiter.admissionClass][waiter.tier];
    let lane = lanes2.get(waiter.route);
    if (!lane) {
      lane = createLane();
      lanes2.set(waiter.route, lane);
    }
    lane.items.push(waiter);
    lane.count += 1;
    this.totalCount += 1;
    for (const key2 of waiter.budgetKeys) {
      this.countsByBudget.set(key2, (this.countsByBudget.get(key2) ?? 0) + 1);
    }
    if (lane.count === 1) {
      this.publishLaneHead(waiter.admissionClass, waiter.tier, lane);
    }
  }
  dequeue(waiter) {
    const lanes2 = this.lanes[waiter.admissionClass][waiter.tier];
    const lane = lanes2.get(waiter.route);
    if (!lane) {
      return;
    }
    lane.count -= 1;
    this.totalCount -= 1;
    for (const key2 of waiter.budgetKeys) {
      const current = this.countsByBudget.get(key2);
      if (current === 1) {
        this.countsByBudget.delete(key2);
      } else if (current !== void 0) {
        this.countsByBudget.set(key2, current - 1);
      }
    }
    const previousHead = lane.items[lane.head];
    this.compact(lane);
    if (lane.count === 0) {
      lane.version += 1;
      lanes2.delete(waiter.route);
      this.compactCandidateHeaps(waiter.admissionClass, waiter.tier);
    } else if (lane.items[lane.head] !== previousHead) {
      lane.version += 1;
      this.publishLaneHead(waiter.admissionClass, waiter.tier, lane);
      this.compactCandidateHeaps(waiter.admissionClass, waiter.tier);
    }
  }
  updateRouteEligibility(admissionClass, route, baseEligible, headroomEligible) {
    for (const tier of TIERS) {
      const lane = this.lanes[admissionClass][tier].get(route);
      if (!lane || lane.baseEligible === baseEligible && lane.headroomEligible === headroomEligible) {
        continue;
      }
      lane.baseEligible = baseEligible;
      lane.headroomEligible = headroomEligible;
      lane.version += 1;
      this.publishLaneHead(admissionClass, tier, lane);
      this.compactCandidateHeaps(admissionClass, tier);
    }
  }
  hasBudget(key2) {
    return this.countsByBudget.has(key2);
  }
  snapshot() {
    return ["general", "network", "checkout"].flatMap(
      (admissionClass) => TIERS.flatMap((tier) => {
        return [...this.lanes[admissionClass][tier].values()].flatMap(
          (lane) => lane.items.slice(lane.head).filter((waiter) => waiter.state === "queued")
        );
      })
    ).sort((left, right) => left.id - right.id);
  }
  nextFitting(admissionClass, effectiveTier, allowBase, allowHeadroom, abort) {
    while (true) {
      const candidates = [];
      if (allowBase) {
        for (const tier of TIERS) {
          const candidate = this.peekValid(this.baseCandidates[admissionClass][tier], "base");
          if (candidate) {
            candidates.push({ waiter: candidate.waiter, slotKind: "base" });
          }
        }
      }
      if (allowHeadroom) {
        const candidate = this.peekValid(this.headroomCandidates[admissionClass], "headroom");
        if (candidate) {
          candidates.push({ waiter: candidate.waiter, slotKind: "headroom" });
        }
      }
      const selected = candidates.sort(
        (left, right) => effectiveTier(left.waiter) - effectiveTier(right.waiter) || left.waiter.id - right.waiter.id || (left.slotKind === "base" ? -1 : 1)
      )[0];
      if (!selected || !selected.waiter.signal?.aborted) {
        return selected ?? null;
      }
      abort(selected.waiter);
    }
  }
  publishLaneHead(admissionClass, tier, lane) {
    const waiter = lane.items[lane.head];
    if (!waiter || waiter.state !== "queued") {
      return;
    }
    const candidate = { lane, waiter, version: lane.version };
    if (lane.baseEligible) {
      this.baseCandidates[admissionClass][tier].push(candidate);
    }
    if (tier === "interactive" && lane.headroomEligible) {
      this.headroomCandidates[admissionClass].push(candidate);
    }
  }
  peekValid(heap, slotKind) {
    return heap.peek((candidate) => this.candidateIsValid(candidate, slotKind));
  }
  candidateIsValid(candidate, slotKind) {
    const { lane, waiter, version } = candidate;
    return version === lane.version && waiter === lane.items[lane.head] && waiter.state === "queued" && (slotKind === "base" ? lane.baseEligible : lane.headroomEligible);
  }
  compactCandidateHeaps(admissionClass, tier) {
    const liveLaneCount = this.lanes[admissionClass][tier].size;
    this.baseCandidates[admissionClass][tier].compactIfOversized(
      liveLaneCount,
      (candidate) => this.candidateIsValid(candidate, "base")
    );
    if (tier === "interactive") {
      this.headroomCandidates[admissionClass].compactIfOversized(
        liveLaneCount,
        (candidate) => this.candidateIsValid(candidate, "headroom")
      );
    }
  }
  compact(lane) {
    let head = lane.head;
    while (head < lane.items.length && lane.items[head].state !== "queued") {
      head += 1;
    }
    lane.head = head;
    if (lane.count === 0) {
      lane.items.length = 0;
      lane.head = 0;
      return;
    }
    const tombstones = lane.items.length - head - lane.count;
    if (head < 256 && (lane.items.length < 256 || tombstones <= lane.count)) {
      return;
    }
    lane.items = lane.items.slice(head).filter((candidate) => candidate.state === "queued");
    lane.head = 0;
  }
};

// src/shared/git/admission/git-admission-state.ts
var os = __toESM(require("node:os"));
var parallelism = typeof os.availableParallelism === "function" ? os.availableParallelism() : 1;
var GENERAL_CAP = Math.max(2, Math.min(4, parallelism - 4));
var NETWORK_CAP = 3;
var CHECKOUT_CAP = 2;
var GENERAL_HEADROOM = 2;
var NETWORK_HEADROOM = 1;
var CHECKOUT_HEADROOM = 1;
var ROUTE_CAP = 2;
var ROUTE_HEADROOM = 1;
var GIT_ADMISSION_AGING_MS = 15e3;
var DEFAULT_ADMISSION_SCHEDULER_CONFIG = {
  generalCap: GENERAL_CAP,
  networkCap: NETWORK_CAP,
  checkoutCap: CHECKOUT_CAP,
  generalHeadroom: GENERAL_HEADROOM,
  networkHeadroom: NETWORK_HEADROOM,
  checkoutHeadroom: CHECKOUT_HEADROOM,
  routeCap: ROUTE_CAP,
  routeHeadroom: ROUTE_HEADROOM,
  agingMs: GIT_ADMISSION_AGING_MS,
  now: () => performance.now()
};
var AdmissionEventPublisher = class {
  constructor(listener) {
    this.listener = listener;
  }
  listener;
  nextSequence = 0;
  publish(details) {
    if (!this.listener) {
      return;
    }
    const event = {
      sequence: this.nextSequence++,
      phase: details.phase,
      waiterId: details.waiter.id,
      args: details.waiter.args,
      tier: details.waiter.tier,
      admissionClass: details.waiter.admissionClass,
      route: details.waiter.route,
      slotKind: details.slotKind,
      queueWaitMs: details.queueWaitMs,
      queued: details.queued,
      budgets: [...details.budgets].map(([key2, budget]) => ({ key: key2, ...budget }))
    };
    try {
      this.listener(event);
    } catch {
    }
  }
};
var ADMISSION_TIER_VALUE = {
  interactive: 0,
  status: 1,
  background: 2
};

// src/shared/git/admission/git-admission-scheduler.ts
function routeKey(request) {
  const distro = request.wslDistro?.trim().toLowerCase();
  return distro ? `wsl:${distro}` : uncRouteKey(request.cwd);
}
var GitAdmissionScheduler = class {
  config;
  budgets = /* @__PURE__ */ new Map();
  waiters = new GitAdmissionWaiterQueue();
  nextWaiterId = 0;
  eventPublisher;
  constructor(config = {}) {
    this.config = { ...DEFAULT_ADMISSION_SCHEDULER_CONFIG, ...config };
    this.eventPublisher = new AdmissionEventPublisher(this.config.onAdmissionEvent);
  }
  acquire(request) {
    if (request.signal?.aborted) {
      return Promise.reject(new DOMException("The operation was aborted.", "AbortError"));
    }
    const enqueuedAt = this.config.now();
    const { admissionClass, route, budgetKeys } = this.resolveBudgets(request);
    return new Promise((resolve8, reject) => {
      const waiter = {
        id: this.nextWaiterId++,
        args: request.args,
        tier: request.tier ?? "status",
        admissionClass,
        route,
        enqueuedAt,
        budgetKeys,
        signal: request.signal,
        state: "queued",
        resolve: resolve8,
        reject,
        onAbort: () => this.abort(waiter)
      };
      this.waiters.enqueue(waiter);
      this.refreshRouteEligibility(admissionClass, route);
      request.signal?.addEventListener("abort", waiter.onAbort, { once: true });
      if (request.signal?.aborted) {
        this.abort(waiter);
        return;
      }
      if (this.slotKindFor(waiter)) {
        this.drain(admissionClass);
      }
    });
  }
  snapshot() {
    const queuedWaiters = this.waiters.snapshot();
    return {
      queued: this.waiters.count,
      queuedWaiters: queuedWaiters.map(({ id, args, tier }) => ({ id, args, tier })),
      candidateCount: this.waiters.candidateCountForTests,
      budgets: Object.fromEntries(
        [...this.budgets].map(([key2, budget]) => [
          key2,
          { baseUsed: budget.baseUsed, headroomUsed: budget.headroomUsed }
        ])
      )
    };
  }
  resolveBudgets(request) {
    const admissionClass = request.admissionClass ?? (classifyGitCommand(request.args) === "network" ? "network" : "general");
    const route = routeKey(request);
    const keys = [admissionClass];
    if (route) {
      keys.push(`route:${admissionClass}:${route}`);
    }
    for (const key2 of keys) {
      this.ensureBudget(key2);
    }
    return { admissionClass, route, budgetKeys: keys };
  }
  ensureBudget(key2) {
    let budget = this.budgets.get(key2);
    if (budget) {
      return budget;
    }
    const isRoute = key2.startsWith("route:");
    const isNetwork = key2 === "network";
    const isCheckout = key2 === "checkout";
    budget = {
      baseCapacity: isRoute ? this.config.routeCap : isNetwork ? this.config.networkCap : isCheckout ? this.config.checkoutCap : this.config.generalCap,
      headroomCapacity: isRoute ? this.config.routeHeadroom : isNetwork ? this.config.networkHeadroom : isCheckout ? this.config.checkoutHeadroom : this.config.generalHeadroom,
      baseUsed: 0,
      headroomUsed: 0
    };
    this.budgets.set(key2, budget);
    return budget;
  }
  effectiveTier(waiter, now) {
    const promotions = Math.floor((now - waiter.enqueuedAt) / this.config.agingMs);
    return waiter.tier === "interactive" ? 0 : Math.max(1, ADMISSION_TIER_VALUE[waiter.tier] - promotions);
  }
  fits(waiter, slotKind) {
    return waiter.budgetKeys.every((key2) => {
      const budget = this.ensureBudget(key2);
      return slotKind === "base" ? budget.baseUsed < budget.baseCapacity : budget.headroomUsed < budget.headroomCapacity;
    });
  }
  slotKindFor(waiter) {
    return this.fits(waiter, "base") ? "base" : waiter.tier === "interactive" && this.fits(waiter, "headroom") ? "headroom" : null;
  }
  drain(admissionClass) {
    while (true) {
      const now = this.config.now();
      const globalBudget = this.ensureBudget(admissionClass);
      const selected = this.waiters.nextFitting(
        admissionClass,
        (waiter) => this.effectiveTier(waiter, now),
        globalBudget.baseUsed < globalBudget.baseCapacity,
        globalBudget.headroomUsed < globalBudget.headroomCapacity,
        (waiter) => this.abort(waiter)
      );
      if (!selected) {
        return;
      }
      this.grant(selected.waiter, selected.slotKind, now);
    }
  }
  grant(waiter, slotKind, now) {
    waiter.state = "granted";
    waiter.slotKind = slotKind;
    for (const key2 of waiter.budgetKeys) {
      const budget = this.ensureBudget(key2);
      if (slotKind === "base") {
        budget.baseUsed += 1;
      } else {
        budget.headroomUsed += 1;
      }
    }
    this.refreshRouteEligibility(waiter.admissionClass, waiter.route);
    this.waiters.dequeue(waiter);
    const queueWaitMs = Math.max(0, now - waiter.enqueuedAt);
    this.publishEvent(waiter, slotKind, "grant", queueWaitMs);
    queueMicrotask(() => {
      if (waiter.state !== "granted") {
        return;
      }
      waiter.state = "settled";
      waiter.signal?.removeEventListener("abort", waiter.onAbort);
      waiter.resolve({
        queueWaitMs,
        release: this.releaseOnce(waiter, slotKind, queueWaitMs)
      });
    });
  }
  releaseOnce(waiter, slotKind, queueWaitMs) {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      for (const key2 of waiter.budgetKeys) {
        const budget = this.ensureBudget(key2);
        if (slotKind === "base") {
          budget.baseUsed -= 1;
        } else {
          budget.headroomUsed -= 1;
        }
      }
      this.refreshRouteEligibility(waiter.admissionClass, waiter.route);
      this.publishEvent(waiter, slotKind, "release", queueWaitMs);
      this.pruneRouteBudgets(waiter.budgetKeys);
      this.drain(waiter.admissionClass);
    };
  }
  abort(waiter) {
    if (waiter.state === "settled") {
      return;
    }
    if (waiter.state === "granted" && waiter.slotKind) {
      this.releaseOnce(
        waiter,
        waiter.slotKind,
        Math.max(0, this.config.now() - waiter.enqueuedAt)
      )();
    }
    const wasQueued = waiter.state === "queued";
    waiter.state = "settled";
    waiter.signal?.removeEventListener("abort", waiter.onAbort);
    if (wasQueued) {
      this.waiters.dequeue(waiter);
      this.pruneRouteBudgets(waiter.budgetKeys);
    }
    waiter.reject(new DOMException("The operation was aborted.", "AbortError"));
  }
  publishEvent(waiter, slotKind, phase, queueWaitMs) {
    this.eventPublisher.publish({
      phase,
      waiter,
      slotKind,
      queueWaitMs,
      queued: this.waiters.count,
      budgets: this.budgets
    });
  }
  pruneRouteBudgets(keys) {
    for (const key2 of keys) {
      const budget = this.budgets.get(key2);
      if (budget && key2.startsWith("route:") && budget.baseUsed === 0 && budget.headroomUsed === 0 && !this.waiters.hasBudget(key2)) {
        this.budgets.delete(key2);
      }
    }
  }
  refreshRouteEligibility(admissionClass, route) {
    const budget = route ? this.ensureBudget(`route:${admissionClass}:${route}`) : null;
    this.waiters.updateRouteEligibility(
      admissionClass,
      route,
      !budget || budget.baseUsed < budget.baseCapacity,
      !budget || budget.headroomUsed < budget.headroomCapacity
    );
  }
};

// src/main/git/command-runner/admission/git-subprocess-admission.ts
var scheduler = new GitAdmissionScheduler();
function acquireGitAdmission(request) {
  if (process.env.ORCA_GIT_ADMISSION_DISABLED === "1") {
    return Promise.resolve({ queueWaitMs: 0, release: () => {
    } });
  }
  return scheduler.acquire({ ...request, tier: resolveGitAdmissionTier(request.tier) });
}
function releaseGitAdmissionAfter(termination, grant) {
  if (termination) {
    void termination.then(grant.release);
  } else {
    grant.release();
  }
}

// src/shared/git/commands/git-credential-prompt-env.ts
var GIT_CONFIG_WSLENV_KEY_RE = /^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/;
var GIT_CONFIG_INDEXED_KEY_RE = /^GIT_CONFIG_(?:KEY|VALUE)_(\d+)$/;
function readValidGitConfigEnvCount(env) {
  const rawCount = env.GIT_CONFIG_COUNT;
  const indexedKeys = Object.keys(env).filter((key2) => GIT_CONFIG_INDEXED_KEY_RE.test(key2));
  if (rawCount === void 0) {
    return indexedKeys.length === 0 ? 0 : null;
  }
  if (!/^(?:0|[1-9]\d*)$/.test(rawCount)) {
    return null;
  }
  const count = Number(rawCount);
  if (!Number.isSafeInteger(count) || indexedKeys.length !== count * 2) {
    return null;
  }
  for (let index = 0; index < count; index++) {
    if (typeof env[`GIT_CONFIG_KEY_${index}`] !== "string" || typeof env[`GIT_CONFIG_VALUE_${index}`] !== "string") {
      return null;
    }
  }
  const hasDanglingIndex = indexedKeys.some((key2) => {
    const match = key2.match(GIT_CONFIG_INDEXED_KEY_RE);
    return !match || String(Number(match[1])) !== match[1] || Number(match[1]) >= count;
  });
  return hasDanglingIndex ? null : count;
}
function gitCredentialPromptGuardEnv(env, platform = process.platform) {
  const next = {
    ...env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: env.GIT_ASKPASS ?? "",
    SSH_ASKPASS: env.SSH_ASKPASS ?? "",
    // Why: GCM can ignore terminal/askpass guards and open its own GUI.
    GCM_INTERACTIVE: "never"
  };
  if (platform === "win32") {
    const configKeys = readValidGitConfigEnvCount(next) === null ? [] : Object.keys(next).filter((key2) => GIT_CONFIG_WSLENV_KEY_RE.test(key2));
    addWslEnvKeys(next, ["GIT_TERMINAL_PROMPT", "GCM_INTERACTIVE", ...configKeys]);
  }
  return next;
}

// src/shared/git/commands/git-output-locale.ts
var UNTRANSLATED_GIT_OUTPUT_ENV = {
  LANGUAGE: "en",
  LC_ALL: "en_US.UTF-8",
  LANG: "en_US.UTF-8"
};

// src/main/git/command-runner/git-environment/git-process-env.ts
function applyGitEnvRecipe(recipe, baseEnv = process.env, platform = process.platform) {
  let next;
  if (recipe.nonInteractive) {
    next = nonInteractiveGitEnv(baseEnv, platform);
  } else if (recipe.untranslatedOutput) {
    next = baseGitProcessEnv(baseEnv);
  } else {
    next = { ...baseEnv };
  }
  if (recipe.optionalLocksDisabled) {
    next.GIT_OPTIONAL_LOCKS = "0";
  }
  return next;
}
function gitOptionalLocksDisabledEnv(env = process.env) {
  return {
    ...env,
    GIT_OPTIONAL_LOCKS: "0"
  };
}
var OFFLINE_GIT_ENV = { GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" };
var CHECKPOINT_IDENTITY_GIT_ENV = {
  GIT_AUTHOR_NAME: "Orca",
  GIT_AUTHOR_EMAIL: "checkpoints@orca.local",
  GIT_COMMITTER_NAME: "Orca",
  GIT_COMMITTER_EMAIL: "checkpoints@orca.local"
};
var PATHSPEC_MODE_RESET_GIT_ENV = {
  GIT_LITERAL_PATHSPECS: "0",
  GIT_GLOB_PATHSPECS: "0",
  GIT_NOGLOB_PATHSPECS: "0",
  GIT_ICASE_PATHSPECS: "0"
};
function baseGitProcessEnv(env = process.env) {
  return { ...env, ...UNTRANSLATED_GIT_OUTPUT_ENV, ...PATHSPEC_MODE_RESET_GIT_ENV };
}
function promptGuardGitEnv(env = process.env, platform = process.platform) {
  return gitCredentialPromptGuardEnv(baseGitProcessEnv(env), platform);
}
function nonInteractiveGitEnv(env = process.env, platform = process.platform) {
  const next = promptGuardGitEnv(env, platform);
  if (platform === "win32") {
    next.WSL_UTF8 = "1";
  }
  if (!next.GIT_SSH_COMMAND && !next.GIT_SSH) {
    next.GIT_SSH_COMMAND = "ssh -o BatchMode=yes";
    if (platform === "win32") {
      addWslEnvKeys(next, ["GIT_SSH_COMMAND"]);
    }
  }
  return next;
}

// src/main/git/command-runner/host-routing/wsl-windows-checkout-git-config.ts
var import_node_path18 = require("node:path");
var WINDOWS_CHECKOUT_GIT_CONFIG_ARGS = [
  "-c",
  "core.autocrlf=true",
  "-c",
  "core.checkStat=minimal"
];
var UNPROVEN_CHECKOUT_WRITE_GIT_CONFIG_ARGS = [
  "-c",
  "core.autocrlf=input"
];
var OTHER_CHECKOUT_SUBCOMMANDS = /* @__PURE__ */ new Set(["clone", "worktree"]);
function writesAnotherCheckout(args) {
  const subcommandIndex = findGitSubcommandIndex(args);
  return subcommandIndex !== -1 && OTHER_CHECKOUT_SUBCOMMANDS.has(args[subcommandIndex]);
}
var LINE_ENDING_SAMPLE_LIMIT = 200;
var LINE_ENDING_SCAN_LIMIT = 10 * LINE_ENDING_SAMPLE_LIMIT;
var LINE_ENDING_MIN_EVIDENCE = 5;
var WSL_WINDOWS_CHECKOUT_TTL_MS = 10 * 6e4;
var CACHE_LIMIT2 = 256;
var states = /* @__PURE__ */ new Map();
function isWslWindowsCheckoutCandidate(cwd, wslDistro, platform = process.platform) {
  return platform === "win32" && Boolean(wslDistro) && Boolean(cwd && /^[A-Za-z]:[/\\]/.test(cwd));
}
function wslWindowsCheckoutKey(cwd, wslDistro) {
  return `${wslDistro.toLowerCase()}\0${import_node_path18.win32.resolve(cwd).toLowerCase()}`;
}
function getWslWindowsCheckoutState(key2) {
  return states.get(key2);
}
function updateState(key2, patch) {
  const next = { ...states.get(key2), ...patch };
  states.delete(key2);
  if (states.size >= CACHE_LIMIT2) {
    const oldest = states.keys().next().value;
    if (oldest !== void 0) {
      states.delete(oldest);
    }
  }
  states.set(key2, next);
}
function recordHostAutocrlf(key2, value, now) {
  updateState(key2, { host: { value, at: now } });
}
function recordLineEndingSample(key2, value, identity, now) {
  updateState(key2, { sample: { value, at: now, identity } });
}
function forgetLineEndingSample(key2) {
  const state = states.get(key2);
  if (state?.sample) {
    states.set(key2, { ...state, sample: void 0 });
  }
}
function isFresh(entry, now) {
  return entry !== void 0 && now - entry.at < WSL_WINDOWS_CHECKOUT_TTL_MS;
}
function parseHostAutocrlf(showOriginOutput) {
  let value = null;
  for (const line of showOriginOutput.split(/\r?\n/)) {
    const match = /\tcore\.autocrlf(?:\s+(.*))?$/i.exec(line);
    if (match) {
      value = (match[1] ?? "true").trim().toLowerCase();
    }
  }
  return value !== null && ["true", "yes", "on", "1"].includes(value) ? "true" : "other";
}
function classifyLineEndingSample(output, outputTruncated) {
  const lines = output.split("\n").filter((line) => line.length > 0);
  if (outputTruncated || lines.length > LINE_ENDING_SAMPLE_LIMIT) {
    return "inconclusive";
  }
  let crlf = 0;
  let lf = 0;
  for (const line of lines) {
    const match = /^i\/(\S*)\s+w\/(\S*)\s+attr\/([^\t]*)\t/.exec(line);
    if (!match || match[1] !== "lf" || match[3].trim() !== "") {
      continue;
    }
    if (match[2] === "crlf") {
      crlf += 1;
    } else if (match[2] === "lf") {
      lf += 1;
    }
  }
  if (crlf + lf < LINE_ENDING_MIN_EVIDENCE) {
    return "inconclusive";
  }
  return crlf * 2 > crlf + lf ? "windows" : "not-windows";
}
function windowsCheckoutGitConfigArgs(args, state, now) {
  if (state?.host?.value !== "true" || state.sample?.value === "not-windows") {
    return [];
  }
  if (isWslDirectGitReadCommand(args)) {
    return WINDOWS_CHECKOUT_GIT_CONFIG_ARGS;
  }
  if (writesAnotherCheckout(args)) {
    return [];
  }
  return state.sample?.value === "windows" && isFresh(state.sample, now) ? WINDOWS_CHECKOUT_GIT_CONFIG_ARGS : UNPROVEN_CHECKOUT_WRITE_GIT_CONFIG_ARGS;
}
function withWslWindowsCheckoutGitConfig(args, cwd, wslDistro, platform = process.platform, now = Date.now()) {
  if (!isWslWindowsCheckoutCandidate(cwd, wslDistro, platform) || !wslDistro) {
    return args;
  }
  const config = windowsCheckoutGitConfigArgs(
    args,
    states.get(wslWindowsCheckoutKey(cwd, wslDistro)),
    now
  );
  return config.length > 0 ? [...config, ...args] : args;
}

// src/main/git/command-runner/host-routing/wsl-windows-checkout-git-probe.ts
var HOST_PROBE_TIMEOUT_MS = 5e3;
var SAMPLE_PROBE_TIMEOUT_MS = 15e3;
var RETRY_BASE_MS = 3e4;
var RETRY_MAX_MS = 10 * 6e4;
var HOST_CONFIG_ARGS = ["config", "--show-origin", "--get-regexp", "^core\\.(autocrlf|eol)$"];
var SAMPLE_SCRIPT = [
  'git -C "$1" rev-parse --is-inside-work-tree >/dev/null || exit 3',
  "tab=$(printf '\\t')",
  'git -C "$1" ls-files --eol | head -n "$3" | grep "^i/lf  *w/[a-z]*  *attr/ *$tab" | head -n "$2"'
].join("\n");
function sampleScript(cwd) {
  const { prelude, words } = wslGuestShellPaths([translateUncArgForWsl(cwd)], 1);
  return `${prelude}set -- ${words[0]} "$@"
${SAMPLE_SCRIPT}`;
}
var pending = /* @__PURE__ */ new Map();
var failures = /* @__PURE__ */ new Map();
function isNotARepository(stderr) {
  return /not a git repository/i.test(stderr);
}
async function defaultRunHostGit(cwd, args) {
  const env = nonInteractiveGitEnv(process.env);
  const result = await (0, import_process_host8.runProcess)({
    program: await resolveSelectedLocalCommand("git", { env, cwd }),
    args: ["-C", cwd, ...args],
    env,
    timeoutMs: HOST_PROBE_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024
  });
  return {
    code: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    timedOut: result.timedOut
  };
}
async function defaultCheckoutIdentity(cwd) {
  try {
    const marker = await (0, import_promises16.stat)(import_node_path19.win32.join(cwd, ".git"), { bigint: true });
    return `${marker.ino}:${marker.birthtimeNs}`;
  } catch {
    return null;
  }
}
function rememberFailure(key2, now) {
  const count = (failures.get(key2)?.count ?? 0) + 1;
  failures.set(key2, {
    count,
    retryAfter: now + Math.min(RETRY_BASE_MS * 2 ** (count - 1), RETRY_MAX_MS)
  });
}
async function admitted(deps, request, queue, work) {
  const grant = await (deps.admit ?? acquireGitAdmission)(request);
  try {
    queue.grantedAt = performance.now();
    queue.queueWaitMs = grant.queueWaitMs;
    return await work();
  } finally {
    grant.release();
  }
}
async function probeHost(key2, options, deps, queue) {
  const now = deps.now ?? Date.now;
  const result = await admitted(
    deps,
    { args: HOST_CONFIG_ARGS, cwd: options.cwd, tier: options.tier },
    queue,
    () => (deps.runHostGit ?? defaultRunHostGit)(options.cwd, HOST_CONFIG_ARGS)
  ).catch(() => null);
  let answer = null;
  if (result && !result.timedOut) {
    if (result.code === 0 || result.code === 1 && result.stderr.trim() === "") {
      answer = parseHostAutocrlf(result.stdout);
    } else if (isNotARepository(result.stderr)) {
      answer = "not-repo";
    }
  }
  if (answer === null) {
    rememberFailure(`host\0${key2}`, now());
    return;
  }
  failures.delete(`host\0${key2}`);
  recordHostAutocrlf(key2, answer, now());
}
async function probeSample(key2, options, deps, queue) {
  const now = deps.now ?? Date.now;
  const identity = await (deps.checkoutIdentity ?? defaultCheckoutIdentity)(options.cwd);
  const result = await admitted(
    deps,
    {
      args: ["ls-files", "--eol"],
      cwd: options.cwd,
      wslDistro: options.wslDistro,
      tier: options.tier
    },
    queue,
    () => (deps.runWsl ?? runWslProcess)({
      distro: options.wslDistro,
      script: sampleScript(options.cwd),
      args: [String(LINE_ENDING_SAMPLE_LIMIT), String(LINE_ENDING_SCAN_LIMIT)],
      loginPath: "preferred",
      timeoutMs: SAMPLE_PROBE_TIMEOUT_MS,
      maxOutputBytes: 1024 * 1024
    })
  ).catch(() => null);
  let answer = null;
  if (result && !result.timedOut) {
    if (result.code === 0) {
      answer = classifyLineEndingSample(result.stdout, result.outputTruncated === true);
    } else if (result.code === 3 && isNotARepository(result.stderr)) {
      answer = "not-windows";
    }
  }
  if (answer === null) {
    rememberFailure(`sample\0${key2}`, now());
    return;
  }
  failures.delete(`sample\0${key2}`);
  recordLineEndingSample(key2, answer, identity, now());
}
function runStage(stage, key2, options, deps) {
  const pendingKey = `${stage}\0${key2}`;
  const running = pending.get(pendingKey);
  if (running) {
    return running;
  }
  const failure = failures.get(pendingKey);
  if (failure && failure.retryAfter > (deps.now ?? Date.now)()) {
    return null;
  }
  const queue = { grantedAt: 0, queueWaitMs: 0 };
  const work = (stage === "host" ? probeHost : probeSample)(key2, options, deps, queue).finally(
    () => pending.delete(pendingKey)
  );
  const probe = { work, queue };
  pending.set(pendingKey, probe);
  return probe;
}
function waitUnlessAborted(work, signal) {
  if (!signal) {
    return work;
  }
  return new Promise((resolve8) => {
    const done = () => {
      signal.removeEventListener("abort", done);
      resolve8();
    };
    if (signal.aborted) {
      resolve8();
      return;
    }
    signal.addEventListener("abort", done, { once: true });
    void work.then(done);
  });
}
async function settle(args, key2, options, signal, deps, observeQueueWait) {
  const now = deps.now ?? Date.now;
  const isRead = isWslDirectGitReadCommand(args);
  if (!isRead && writesAnotherCheckout(args)) {
    return;
  }
  const waitForStage = async (stage) => {
    const joinedAt = performance.now();
    const probe = runStage(stage, key2, options, deps);
    if (!probe) {
      return;
    }
    await waitUnlessAborted(probe.work, signal);
    const { grantedAt, queueWaitMs } = probe.queue;
    if (!signal?.aborted && grantedAt > joinedAt && queueWaitMs > 0) {
      observeQueueWait?.(Math.min(queueWaitMs, grantedAt - joinedAt));
    }
  };
  let state = getWslWindowsCheckoutState(key2);
  if (!state?.host || !isRead && !isFresh(state.host, now())) {
    await waitForStage("host");
  } else if (!isFresh(state.host, now())) {
    void runStage("host", key2, options, deps);
  }
  state = getWslWindowsCheckoutState(key2);
  if (state?.host?.value !== "true") {
    return;
  }
  if (isRead) {
    if (!isFresh(state.sample, now())) {
      void runStage("sample", key2, options, deps);
    }
    return;
  }
  const identityOf = deps.checkoutIdentity ?? defaultCheckoutIdentity;
  const identity = await identityOf(options.cwd);
  if (state.sample && identity !== state.sample.identity) {
    forgetLineEndingSample(key2);
  }
  if (!isFresh(getWslWindowsCheckoutState(key2)?.sample, now())) {
    await waitForStage("sample");
    if (getWslWindowsCheckoutState(key2)?.sample?.identity !== await identityOf(options.cwd)) {
      forgetLineEndingSample(key2);
    }
  }
}
function pendingWslWindowsCheckoutGitConfig(args, options, deps = {}) {
  const { cwd, wslDistro } = options;
  if (!isWslWindowsCheckoutCandidate(cwd, wslDistro, deps.platform ?? process.platform) || !wslDistro) {
    return null;
  }
  return settle(
    args,
    wslWindowsCheckoutKey(cwd, wslDistro),
    { cwd, wslDistro, tier: options.admissionTier },
    options.signal,
    deps,
    options.observeQueueWait
  );
}

// src/main/wsl/filesystem/wsl-automount-root.ts
var import_process_host14 = __toESM(require_run_process());

// src/main/wsl/discovery/distro-catalog.ts
var import_process_host13 = __toESM(require_run_process());

// src/main/wsl/discovery/wsl-distro-list-output.ts
function filterUserWslDistros(distros) {
  return distros.filter((distro) => !distro.toLowerCase().startsWith("docker-desktop"));
}
function parseWslDistros(output) {
  return output.replaceAll(String.fromCharCode(0), "").split(/\r?\n/).map((line) => line.trim().replace(/^\*\s*/, "")).filter(Boolean);
}

// src/main/wsl/discovery/wsl-distro-retry.ts
function wslDistroListRetryDelayMs(emptyStreak) {
  return Math.min(15e3 * 2 ** (emptyStreak - 1), 5 * 6e4);
}

// src/main/wsl/discovery/wsl-availability.ts
var import_process_host10 = __toESM(require_run_process());

// src/main/wsl/discovery/wsl-discovery-change.ts
var listeners2 = /* @__PURE__ */ new Set();
var revision = 0;
function notifyWslDiscoveryChanged() {
  revision += 1;
  for (const listener of listeners2) {
    try {
      listener();
    } catch (error) {
      console.warn("[wsl] discovery change listener failed:", error);
    }
  }
}

// src/main/wsl/discovery/wsl-installation.ts
var import_process_host9 = __toESM(require_run_process());
var import_wsl_not_installed_latch = __toESM(require_wsl_not_installed_latch());
var import_windows_system_binary4 = __toESM(require_windows_system_binary());

// src/main/windows/windows-native-registry.ts
var import_node_path21 = require("node:path");

// src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts
var ORCAD_WINDOWS_PROCESS_TREE_FILENAME = "windows-process-tree.node";
var ORCAD_WINDOWS_REGISTRY_FILENAME = "windows-registry.node";
var ORCAD_SERVER_TARGET_FILENAME = ".server-target";
var ORCAD_NODE_RUNTIME_MARKER_FILENAME = ".runtime-node";
var ORCAD_NODE_PTY_DIR = "node_modules/node-pty";
var ORCAD_CLI_ENTRY_FILENAME = "out/cli/index.js";
var ORCAD_CLI_PACKAGE_FILENAME = "out/package.json";
var ORCAD_NODE_PTY_JS_ARTIFACTS = [
  "package.json",
  "lib/conpty_console_list_agent.js",
  "lib/eventEmitter2.js",
  "lib/index.js",
  "lib/interfaces.js",
  "lib/shared/conout.js",
  "lib/terminal.js",
  "lib/types.js",
  "lib/unixTerminal.js",
  "lib/utils.js",
  "lib/windowsConoutConnection.js",
  "lib/windowsPtyAgent.js",
  "lib/windowsTerminal.js",
  "lib/worker/conoutSocketWorker.js"
].map((file) => `${ORCAD_NODE_PTY_DIR}/${file}`);
var ORCAD_PARCEL_WATCHER_ENTRY = "node_modules/@parcel/watcher/index.js";
var ORCAD_PARCEL_WATCHER_NATIVE = "node_modules/@parcel/watcher/watcher.node";
var ORCAD_EMOJI_SHORTCODE_DATASET = "node_modules/emojibase-data/en/shortcodes/emojibase.json";
var ORCAD_LAUNCHER_FILENAME = "orcad.js";
var ORCAD_SERVER_ENTRY_FILENAME = "orcad-server.js";
var ORCAD_BOOT_FILENAME = "orcad-boot.js";
var ORCAD_FOREIGN_SQLITE_READER_ENTRY = "foreign-sqlite-reader-entry.js";
var ORCAD_PORT_SCAN_COMMAND_WORKER_ENTRY = "port-scan-command-worker-entry.js";
var ORCAD_SESSION_SCANNER_SERVICE_ENTRY = "session-scanner-service-entry.js";
var ORCAD_SESSION_SEARCH_WORKER_ENTRY = "session-search-worker-entry.js";
var ORCAD_COMPUTER_SIDECAR_ENTRY = "computer-sidecar.js";
var ORCAD_COMPUTER_USE_RUNTIME_ARTIFACTS = [
  "computer-use-linux/runtime.py",
  "computer-use-windows/runtime.ps1"
];
var ORCAD_RIPGREP_LICENSE_ARTIFACTS = [
  "ripgrep/licenses/JEMALLOC-COPYING",
  "ripgrep/licenses/LICENSE-MIT",
  "ripgrep/licenses/LLVM-LIBUNWIND-LICENSE.TXT",
  "ripgrep/licenses/MUSL-COPYRIGHT",
  "ripgrep/licenses/PCRE2-LICENCE.md",
  "ripgrep/licenses/README.md",
  "ripgrep/licenses/RUST-CRATE-NOTICES.txt",
  "ripgrep/licenses/SLJIT-LICENSE",
  "ripgrep/licenses/UNLICENSE"
];
var ORCAD_PLUGIN_AUTHORING_ARTIFACTS = [
  "declarative/orca.d.ts",
  "declarative/orca-components.d.ts",
  "declarative/orca-components-layout.d.ts",
  "declarative/orca-components-data.d.ts",
  "declarative/orca-runtime.mjs",
  "declarative/orca-testing.mjs",
  "declarative/orca-test-hooks.mjs",
  "declarative/orca-test-register.mjs",
  "types/orca-host.d.ts",
  "types/orca-frame.d.ts",
  "types/orca-worker.d.ts",
  "types/orca-services.d.ts",
  "types/orca-testing.d.ts"
].map((file) => `resources/plugins/${file}`);
var ORCAD_NATIVE_CHAT_VISUALS_ARTIFACTS = [
  "native-chat-visuals/.claude-plugin/plugin.json",
  "native-chat-visuals/skills/orca-chat-visuals/SKILL.md"
];
var ORCAD_MOBILE_WEB_DIR = "out/mobile-web";
var ORCAD_MOBILE_WEB_MANIFEST = `${ORCAD_MOBILE_WEB_DIR}/manifest.json`;
var ORCAD_ARTIFACTS = [
  { filename: ORCAD_CLI_ENTRY_FILENAME },
  { filename: ORCAD_CLI_PACKAGE_FILENAME },
  { filename: ORCAD_LAUNCHER_FILENAME },
  // Loaded by the launcher on the pinned Node; it verifies and starts the server.
  { filename: ORCAD_BOOT_FILENAME },
  { filename: ORCAD_SERVER_ENTRY_FILENAME },
  // Forked so a native @parcel/watcher fault kills the child, not the server.
  { filename: "parcel-watcher-process-entry.js" },
  // Forked so PTYs outlive the runtime process; its absence makes every restart destructive.
  { filename: "daemon-entry.js" },
  { filename: "runtime-environment-store-worker-entry.js" },
  { filename: "profile-state-writer-worker-entry.js" },
  { filename: "profile-state-backup-worker-entry.js" },
  { filename: "command-path-directory-worker-entry.js" },
  // Worker thread that reads other apps' SQLite (the OpenCode binder and history) off the event loop.
  { filename: ORCAD_FOREIGN_SQLITE_READER_ENTRY },
  { filename: "journal-sql-worker-entry.js" },
  { filename: "journal-sql-reader-entry.js" },
  // Terminal agent identity SQL runs in this worker thread, off the hook server's loop.
  { filename: "agent-identity-worker-entry.js" },
  // Bot stores' SQL (items) runs in this worker thread, off the event loop.
  { filename: "bots-db-worker-entry.js" },
  // Codex launch trust grants edit configs and the ownership ledger in this worker thread.
  { filename: "codex-project-trust-worker-entry.js" },
  { filename: "codex-history-disk-usage-worker-entry.js" },
  { filename: "codex-account-copies-worker-entry.js" },
  // Routine GitHub cache saves commit in this worker thread, off the event loop.
  { filename: "github-cache-writer-worker-entry.js" },
  { filename: "codex-rollout-history-references-worker-entry.js" },
  // Orchestration read queries (connector worker activity) run in this worker thread, off the event loop.
  { filename: "orchestration-reader-entry.js" },
  { filename: "page-metadata-worker-entry.js" },
  { filename: ORCAD_PORT_SCAN_COMMAND_WORKER_ENTRY },
  // Forked so transcript parsing stays off the server's event loop.
  { filename: ORCAD_SESSION_SCANNER_SERVICE_ENTRY },
  // Forked so a stalled WSL UNC syscall can be killed without pinning libuv threads.
  { filename: "wsl-transcript-fs-process-entry.js" },
  // Session search queries run in a worker thread, also off the event loop.
  { filename: ORCAD_SESSION_SEARCH_WORKER_ENTRY },
  // Account worker threads keep CLI probes and Claude setup off the event loop.
  { filename: "worker-thread-child-process-entry.js" },
  { filename: "speech-migration-worker-entry.js" },
  { filename: "claude-profile-setup-worker-entry.js" },
  // Claude fork and rewind copy a transcript in a worker thread, off the event loop.
  { filename: "claude-conversation-fork-worker-entry.js" },
  // Stats & Usage scans this host's agent transcripts in a worker thread, off the event loop.
  { filename: "usage-scan-worker-entry.js" },
  { filename: "workspace-space-scan-worker-entry.js" },
  // Dictation loads the recognizer named by orca serve (#31174).
  { filename: "stt-worker.js" },
  // Reads a Drive PDF's text off the event loop for `orca drive read`.
  { filename: "google-pdf-text-worker-entry.js" },
  // Lists sites with cookies in a source browser profile off the event loop.
  { filename: "browser-cookie-source-sites-worker-entry.js" },
  // The forked computer sidecar finds platform runtimes beside itself (#31777).
  { filename: ORCAD_COMPUTER_SIDECAR_ENTRY },
  ...ORCAD_COMPUTER_USE_RUNTIME_ARTIFACTS.map((filename) => ({ filename })),
  // Target-specific even when the JavaScript bundle is shared across packaged slots.
  { filename: ORCAD_SERVER_TARGET_FILENAME },
  // orcad never depends on a host runtime or host-installed native module.
  { filename: ORCAD_NODE_RUNTIME_MARKER_FILENAME },
  { filename: ORCAD_PARCEL_WATCHER_ENTRY },
  { filename: ORCAD_PARCEL_WATCHER_NATIVE },
  { filename: ORCAD_EMOJI_SHORTCODE_DATASET },
  ...ORCAD_NODE_PTY_JS_ARTIFACTS.map((filename) => ({ filename })),
  ...ORCAD_RIPGREP_LICENSE_ARTIFACTS.map((filename) => ({ filename })),
  ...ORCAD_NATIVE_CHAT_VISUALS_ARTIFACTS.map((filename) => ({ filename })),
  ...ORCAD_PLUGIN_AUTHORING_ARTIFACTS.map((filename) => ({ filename })),
  // Missing page suppresses mobileWeb.bundle.v1, leaving paired phones without a page.
  { filename: ORCAD_MOBILE_WEB_MANIFEST }
];

// src/shared/runtime/install-sibling-require.ts
var import_node_module2 = require("node:module");
var import_node_path20 = require("node:path");

// src/shared/runtime/desktop-bun-aot-runtime.ts
var ORCA_APP_RESOURCES_PATH_ENV = "ORCA_APP_RESOURCES_PATH";

// src/shared/runtime/install-sibling-require.ts
function compiledSiblingBaseDir() {
  const resourcesDir = process.env[ORCA_APP_RESOURCES_PATH_ENV]?.trim();
  if (resourcesDir && (0, import_node_path20.isAbsolute)(resourcesDir)) {
    return resourcesDir;
  }
  return (0, import_node_path20.dirname)(process.execPath);
}
function installSiblingDir(fallbackDir) {
  return isBunCompiledExecutable() ? compiledSiblingBaseDir() : fallbackDir;
}
function installSiblingRequire(fallbackFilename) {
  return (0, import_node_module2.createRequire)(
    isBunCompiledExecutable() ? (0, import_node_path20.join)(compiledSiblingBaseDir(), "package.json") : fallbackFilename
  );
}

// src/main/windows/windows-native-registry.ts
var requireFromMain = installSiblingRequire(__filename);
var WINDOWS_REGISTRY_CONTRACT_VERSION = 2;
var HK = { CU: 2147483649, LM: 2147483650 };
function wrapStagedWindowsRegistry(raw) {
  const getKey = raw.getKey;
  if (typeof getKey !== "function" || raw.contractVersion !== WINDOWS_REGISTRY_CONTRACT_VERSION) {
    throw Object.assign(new Error(`Stale staged ${ORCAD_WINDOWS_REGISTRY_FILENAME}: rebuild it`), {
      code: "ERR_ORCA_STALE_NATIVE_ADDON"
    });
  }
  return {
    HK,
    getRegistryKey: (root, path6) => {
      const values = getKey(root, path6);
      if (!values) {
        return null;
      }
      const byName = /* @__PURE__ */ Object.create(null);
      for (const value of values) {
        byName[value.name] = value;
      }
      return byName;
    }
  };
}
var staged;
function isModuleNotFound(error) {
  return error instanceof Error && "code" in error && error.code === "MODULE_NOT_FOUND";
}
function loadStagedWindowsRegistry() {
  if (staged === void 0) {
    try {
      const path6 = (0, import_node_path21.join)(installSiblingDir(__dirname), ORCAD_WINDOWS_REGISTRY_FILENAME);
      staged = { registry: wrapStagedWindowsRegistry(requireFromMain(path6)) };
    } catch (error) {
      staged = isModuleNotFound(error) ? { registry: null } : { error };
    }
  }
  if ("error" in staged) {
    throw staged.error;
  }
  return staged.registry;
}
function windowsRegistryAppRoots(moduleDir, resourcesPath) {
  const parts = moduleDir.split(/[\\/]/);
  const at = Math.max(parts.lastIndexOf("out"), parts.lastIndexOf("src"));
  const root = at > 0 ? parts.slice(0, at).join(import_node_path21.sep) || import_node_path21.sep : null;
  const asar = root !== null && /^app\.asar(?:\.unpacked)?$/.test((0, import_node_path21.basename)(root));
  return [
    ...resourcesPath ? [resourcesPath] : [],
    ...root ? [root] : [],
    ...root && asar ? [(0, import_node_path21.dirname)(root)] : []
  ];
}
function appResourcesPathFromEnv() {
  const resources = process.env[ORCA_APP_RESOURCES_PATH_ENV]?.trim();
  return resources && (0, import_node_path21.isAbsolute)(resources) ? resources : void 0;
}
function appRoots() {
  const resources = "resourcesPath" in process && typeof process.resourcesPath === "string" ? process.resourcesPath : appResourcesPathFromEnv();
  return windowsRegistryAppRoots(__dirname, resources);
}
function trustedWindowsRegistryPackagePath(resolved3, roots) {
  for (const root of roots) {
    const fromRoot = (0, import_node_path21.relative)(root, resolved3);
    if (fromRoot !== "" && !fromRoot.startsWith("..") && !(0, import_node_path21.isAbsolute)(fromRoot)) {
      return resolved3;
    }
  }
  throw new Error(`refusing @orca/windows-registry outside the app: ${resolved3}`);
}
var packaged;
function loadWindowsNativeRegistry() {
  const registry = loadStagedWindowsRegistry();
  if (registry) {
    return registry;
  }
  if (process.env.ORCA_ORCAD_SLOT_BUNDLE === "1" || isBunCompiledExecutable() && !appResourcesPathFromEnv()) {
    throw new Error(`This orcad slot is missing ${ORCAD_WINDOWS_REGISTRY_FILENAME}; reinstall it`);
  }
  if (!packaged) {
    const path6 = trustedWindowsRegistryPackagePath(
      requireFromMain.resolve("@orca/windows-registry"),
      appRoots()
    );
    packaged = requireFromMain(path6);
  }
  return packaged;
}

// src/main/wsl/discovery/wsl-installation.ts
var WSL_SERVICE_NAMES = ["WSLService", "LxssManager"];
var SERVICE_QUERY_TIMEOUT_MS = 5e3;
var ERROR_SERVICE_DOES_NOT_EXIST = 1060;
var UNKNOWN_INSTALLATION_TTL_MS = 6e4;
var SERVICES_KEY = "SYSTEM\\CurrentControlSet\\Services\\";
var serviceRegistered;
function readWslServiceKey() {
  if (serviceRegistered === void 0) {
    let registry = null;
    try {
      registry = loadWindowsNativeRegistry();
    } catch {
    }
    const keys = WSL_SERVICE_NAMES.map((name) => {
      try {
        return registry ? registry.getRegistryKey(registry.HK.LM, SERVICES_KEY + name) != null : null;
      } catch {
        return null;
      }
    });
    serviceRegistered = keys.includes(true) ? true : keys.includes(null) ? null : false;
  }
  return serviceRegistered;
}
function wslServiceKeyRegistered() {
  return readWslServiceKey() === true;
}
function wslServiceRegistryReadable() {
  return process.platform !== "win32" || readWslServiceKey() !== null;
}
var installation = null;
var installationProbe = null;
var unknownUntilMs = 0;
async function serviceQuerySpec(name) {
  return {
    program: (0, import_windows_system_binary4.windowsSystem32Binary)("sc.exe"),
    args: ["query", name],
    timeoutMs: SERVICE_QUERY_TIMEOUT_MS,
    cwd: await resolveWslInteropSpawnCwdAsync()
  };
}
function classifyServiceQuery(result) {
  if (result.code === 0) {
    return "present";
  }
  return result.code === ERROR_SERVICE_DOES_NOT_EXIST ? "absent" : "unknown";
}
function combineServiceQueries(results) {
  if (results.includes("present")) {
    return "present";
  }
  if (results.length > 0 && results.every((result) => result === "absent")) {
    return "absent";
  }
  return "unknown";
}
function rememberInstallation(found) {
  if (found !== "unknown") {
    installation = found;
  } else {
    unknownUntilMs = Date.now() + UNKNOWN_INSTALLATION_TTL_MS;
  }
  if (found === "absent") {
    (0, import_wsl_not_installed_latch.latchWslNotInstalled)();
  }
  return found;
}
async function queryServices() {
  const results = [];
  for (const name of WSL_SERVICE_NAMES) {
    try {
      results.push(classifyServiceQuery(await (0, import_process_host9.runProcess)(await serviceQuerySpec(name))));
    } catch {
      results.push("unknown");
      break;
    }
    if (results.at(-1) === "present") {
      break;
    }
  }
  return rememberInstallation(combineServiceQueries(results));
}
function cachedInstallation() {
  if (installation) {
    return installation;
  }
  if (wslServiceKeyRegistered()) {
    installation = "present";
    return installation;
  }
  return Date.now() < unknownUntilMs ? "unknown" : null;
}
function peekWslInstallation() {
  if (process.platform !== "win32") {
    return "absent";
  }
  return cachedInstallation() ?? (unknownUntilMs > 0 ? "unknown" : null);
}
function readWslInstallation() {
  if (process.platform !== "win32") {
    return Promise.resolve("absent");
  }
  const cached2 = cachedInstallation();
  if (cached2) {
    return Promise.resolve(cached2);
  }
  if (installationProbe) {
    return installationProbe;
  }
  const probe = queryServices().finally(() => {
    if (installationProbe === probe) {
      installationProbe = null;
    }
  });
  installationProbe = probe;
  return probe;
}

// src/main/wsl/discovery/wsl-availability.ts
var wslAvailableCache = null;
var wslAvailabilityCacheGeneration = 0;
var WSL_AVAILABILITY_DEFINITIVE_TTL_MS = 10 * 6e4;
var WSL_AVAILABILITY_MAX_RETRY_DELAY_MS = 30 * 6e4;
function dropStaleWslAvailabilityFailure() {
  wslAvailabilityCacheGeneration += 1;
  if (wslAvailableCache && !wslAvailableCache.available && !("unsupported" in wslAvailableCache) && !("installationAbsent" in wslAvailableCache)) {
    wslAvailableCache = null;
    notifyWslDiscoveryChanged();
  }
}

// src/main/wsl/discovery/wsl-console-running-distros.ts
var import_node_module3 = require("node:module");
var import_windows_system_binary5 = __toESM(require_windows_system_binary());

// src/main/windows/conpty-spawn-time.ts
var spawnStartedAtByPty = /* @__PURE__ */ new WeakMap();
function recordConptySpawnStartedAt(proc, startedAtMs) {
  spawnStartedAtByPty.set(proc, startedAtMs);
}

// src/main/windows/bundled-conpty-fallback.ts
var BUNDLED_CONPTY_FAILURE_PREFIXES = [
  "Cannot launch conpty: ConptyCreatePseudoConsole failed",
  "Cannot launch conpty: GetProcAddress(ConptyCreatePseudoConsole) failed",
  "Failed to load conpty.dll",
  "Cannot find conpty.dll",
  "Failed to get conpty.node module"
];
var BUNDLED_CONPTY_RETRY_AFTER_MS = 10 * 6e4;
var BUNDLED_CONPTY_RETRY_AFTER_SPAWNS = 20;
var bundledConptyFailure = null;
var fallbackLogged = false;
function memoActive(memo) {
  return Date.now() - memo.at < BUNDLED_CONPTY_RETRY_AFTER_MS && memo.systemSpawns < BUNDLED_CONPTY_RETRY_AFTER_SPAWNS;
}
function isBundledConptyFailure(error) {
  const message = errorMessage(error);
  return BUNDLED_CONPTY_FAILURE_PREFIXES.some((prefix) => message.startsWith(prefix));
}
function spawnWithSystemConptyFallback(spawn3, label) {
  if (process.platform !== "win32") {
    return spawn3(false);
  }
  const startedAt = Date.now();
  const proc = spawnPreferringBundledConpty(spawn3, label);
  recordConptySpawnStartedAt(proc, startedAt);
  return proc;
}
function spawnPreferringBundledConpty(spawn3, label) {
  if (bundledConptyFailure !== null && memoActive(bundledConptyFailure)) {
    bundledConptyFailure.systemSpawns += 1;
    return spawn3(false);
  }
  try {
    const proc = spawn3(true);
    if (bundledConptyFailure !== null) {
      bundledConptyFailure = null;
      console.warn(`[pty] Bundled ConPTY works again for "${label}"; leaving the system ConPTY`);
    }
    return proc;
  } catch (bundledError) {
    if (!isBundledConptyFailure(bundledError)) {
      throw bundledError;
    }
    let proc;
    try {
      proc = spawn3(false);
    } catch (systemError) {
      throw new Error(
        `${errorMessage(bundledError)}; system ConPTY fallback also failed: ${errorMessage(systemError)}`
      );
    }
    bundledConptyFailure = { message: errorMessage(bundledError), at: Date.now(), systemSpawns: 0 };
    if (!fallbackLogged) {
      fallbackLogged = true;
      console.warn(
        `[pty] Bundled ConPTY failed for "${label}" (${bundledConptyFailure.message}); using the system ConPTY and retrying the bundled one periodically`
      );
    }
    return proc;
  }
}

// src/main/wsl/discovery/wsl-console-running-distros.ts
var MAX_OUTPUT_CHARS = 64 * 1024;
var CURSOR_POSITION = /\u001b\[\d*(?:;\d*)?[Hf]/g;
var registeredPtyBackend = null;
var spawnWslConsole = async (args) => {
  const options = {
    name: "xterm",
    cols: 512,
    rows: 50,
    cwd: await resolveWslInteropSpawnCwdAsync(),
    env: process.env
  };
  if (registeredPtyBackend) {
    return registeredPtyBackend((0, import_windows_system_binary5.windowsSystem32Binary)("wsl.exe"), args, options);
  }
  if (typeof __ORCA_BUN_AOT__ === "boolean" && __ORCA_BUN_AOT__) {
    throw new Error("WSL console fallback requires a registered PTY backend in Bun AOT runtime");
  }
  const requireFromMain3 = (0, import_node_module3.createRequire)(__filename);
  const nodePty = requireFromMain3("node-pty");
  const binary = (0, import_windows_system_binary5.windowsSystem32Binary)("wsl.exe");
  return spawnWithSystemConptyFallback(
    (useConptyDll) => nodePty.spawn(binary, args, { ...options, useConptyDll }),
    binary
  );
};
var DISTRO_ROW = /^\s*\*?\s*([^\s(\uff08]+)\s*(?:[(\uff08].*[)\uff09])?\s*$/;
function consoleText(output) {
  return stripAnsiEscapeSequences(output.replace(CURSOR_POSITION, "\n"));
}
function parseConsoleWslDistros(output, registered) {
  const byKey = new Map(registered.map((distro) => [distro.toLowerCase(), distro]));
  const found = /* @__PURE__ */ new Set();
  for (const line of consoleText(output).split(/\r?\n|\r/)) {
    const distro = byKey.get(DISTRO_ROW.exec(line)?.[1]?.toLowerCase() ?? "");
    if (distro) {
      found.add(distro);
    }
  }
  return [...found];
}
function consoleRunningVerdict(output, exitCode, registered) {
  const running = parseConsoleWslDistros(output, registered);
  if (exitCode === 0 && running.length > 0) {
    return running;
  }
  return new Error(`wsl.exe console list was not recognisable (exit ${exitCode})`);
}
async function listRunningWslDistrosViaConsole(registered, timeoutMs, spawn3 = spawnWslConsole) {
  const proc = await spawn3(["--list", "--running"]);
  return new Promise((resolve8, reject) => {
    let output = "";
    let settled = false;
    const subscriptions = [];
    const finish = (verdict) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      subscriptions.forEach((subscription) => subscription.dispose());
      if (verdict instanceof Error) {
        try {
          proc.kill();
        } catch {
        }
        reject(verdict);
        return;
      }
      resolve8(verdict);
    };
    const timer = setTimeout(() => finish(new Error("wsl.exe console list timed out")), timeoutMs);
    subscriptions.push(
      proc.onData((data) => {
        output += data;
        if (output.length > MAX_OUTPUT_CHARS) {
          finish(new Error("wsl.exe console list output exceeded its limit"));
        }
      }),
      // node-pty / Rust PTY host reports exit only after the console's output has drained.
      proc.onExit(({ exitCode }) => finish(consoleRunningVerdict(output, exitCode, registered)))
    );
  });
}

// src/main/wsl/discovery/wsl-distro-registry-id.ts
var import_process_host12 = __toESM(require_run_process());
var import_windows_system_binary7 = __toESM(require_windows_system_binary());

// src/main/windows/reg-exe-output-decoding.ts
var import_node_buffer = require("node:buffer");
var import_process_host11 = __toESM(require_run_process());
var import_windows_system_binary6 = __toESM(require_windows_system_binary());

// src/shared/shell/launch/windows-oem-code-page.ts
var OEM_CODE_PAGE_ENCODINGS = {
  "866": "ibm866",
  "874": "windows-874",
  "932": "shift_jis",
  "936": "gbk",
  "949": "euc-kr",
  "950": "big5",
  "1258": "windows-1258"
};
function textDecoderForOemCodePage(codePage) {
  const encoding = typeof codePage === "string" ? OEM_CODE_PAGE_ENCODINGS[codePage] : void 0;
  return encoding ? new TextDecoder(encoding) : null;
}

// src/main/windows/windows-shell-output-decoding.ts
var MIXED_LINE_DECODE_BYTES = 64 * 1024;

// src/main/windows/reg-exe-output-decoding.ts
var OEM_CODE_PAGE_KEY = "SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage";
var OEM_CODE_PAGE_QUERY_TIMEOUT_MS = 1e3;
var oemCodePage;
async function queryOemCodePage() {
  try {
    const registry = loadWindowsNativeRegistry();
    const page2 = registry.getRegistryKey(registry.HK.LM, OEM_CODE_PAGE_KEY)?.OEMCP?.value;
    return typeof page2 === "string" ? page2 : null;
  } catch {
  }
  const result = await (0, import_process_host11.runProcess)({
    program: (0, import_windows_system_binary6.windowsSystem32Binary)("reg.exe"),
    args: ["query", `HKLM\\${OEM_CODE_PAGE_KEY}`, "/v", "OEMCP"],
    timeoutMs: OEM_CODE_PAGE_QUERY_TIMEOUT_MS
  });
  const page = result.code === 0 ? /^\s*OEMCP\s+REG_SZ\s+(\d+)\s*$/im.exec(result.stdout)?.[1] : null;
  if (!page) {
    throw new Error("reg.exe did not name the OEM code page");
  }
  return page;
}
function readOemCodePage() {
  oemCodePage ??= queryOemCodePage().catch(() => {
    oemCodePage = void 0;
    return null;
  });
  return oemCodePage;
}
async function decodeRegExeOutput(bytes) {
  if (process.platform !== "win32" || (0, import_node_buffer.isUtf8)(bytes)) {
    return bytes.toString("utf8");
  }
  const decoder = textDecoderForOemCodePage(await readOemCodePage());
  return decoder ? decoder.decode(bytes) : bytes.toString("utf8");
}

// src/main/wsl/discovery/wsl-distro-registry-id.ts
var LXSS_SUBKEY = "Software\\Microsoft\\Windows\\CurrentVersion\\Lxss";
var LXSS_KEY = `HKCU\\${LXSS_SUBKEY}`;
var REG_QUERY_TIMEOUT_MS = 5e3;
var GUID_SUBKEY = /\\\{([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}\s*$/i;
var VALUE_LINE = /^\s+(\S+)\s+REG_\w+\s+(.*?)\s*$/;
var VM_MODE_FLAG = 8;
function wslVersionOfFlags(flags) {
  if (!/^0x[0-9a-f]+$/i.test(flags)) {
    return null;
  }
  return Number.parseInt(flags, 16) & VM_MODE_FLAG ? 2 : 1;
}
function parseWslDistroRegistrations(output) {
  const registrations = [];
  let current = null;
  const flush = () => {
    if (current?.distro) {
      registrations.push({ id: current.id, distro: current.distro, version: current.version });
    }
  };
  for (const line of output.split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) {
      flush();
      const key2 = GUID_SUBKEY.exec(line);
      current = key2?.[1] ? { id: key2[1].toLowerCase(), distro: null, version: null } : null;
      continue;
    }
    const value = VALUE_LINE.exec(line);
    if (!current || !value) {
      continue;
    }
    if (value[1] === "DistributionName") {
      current.distro = value[2];
    } else if (value[1] === "Flags") {
      current.version = wslVersionOfFlags(value[2]);
    }
  }
  flush();
  return registrations;
}
var DEFAULT_DISTRIBUTION_LINE = /^\s+DefaultDistribution\s+REG_SZ\s+\{?([0-9a-f-]{36})\}?\s*$/im;
function parseDefaultWslDistroId(output) {
  return DEFAULT_DISTRIBUTION_LINE.exec(output)?.[1]?.toLowerCase() ?? null;
}
function regQuerySpec(args) {
  return { program: (0, import_windows_system_binary7.windowsSystem32Binary)("reg.exe"), args, timeoutMs: REG_QUERY_TIMEOUT_MS };
}
var defaultRegQuery = async (args) => {
  const result = await (0, import_process_host12.runProcess)({ ...regQuerySpec(args), captureStdoutAsBytes: true });
  return {
    code: result.code,
    stdout: await decodeRegExeOutput(result.stdoutBytes ?? Buffer.alloc(0))
  };
};
function withNativeDistroNames(registrations) {
  let registry;
  try {
    registry = loadWindowsNativeRegistry();
  } catch {
    return registrations;
  }
  return registrations.map((registration) => {
    try {
      const name = registry.getRegistryKey(registry.HK.CU, `${LXSS_SUBKEY}\\{${registration.id}}`)?.DistributionName?.value;
      return typeof name === "string" && name ? { ...registration, distro: name } : registration;
    } catch {
      return registration;
    }
  });
}
async function readLxssRegistry(query = defaultRegQuery) {
  if (process.platform !== "win32" && query === defaultRegQuery) {
    return null;
  }
  let result;
  try {
    result = await query(["query", LXSS_KEY, "/s"]);
  } catch {
    return null;
  }
  if (result.code !== 0) {
    return null;
  }
  const registrations = parseWslDistroRegistrations(result.stdout);
  return {
    registrations: query === defaultRegQuery ? withNativeDistroNames(registrations) : registrations,
    defaultId: parseDefaultWslDistroId(result.stdout)
  };
}
async function readWslDistroRegistrations(query = defaultRegQuery) {
  return (await readLxssRegistry(query))?.registrations ?? null;
}

// src/main/wsl/discovery/wsl-registered-distro-fallback.ts
function registeredUserWslDistros(lxss) {
  if (!lxss) {
    return [];
  }
  const { registrations, defaultId } = lxss;
  const ordered = [
    ...registrations.filter(({ id }) => id === defaultId),
    ...registrations.filter(({ id }) => id !== defaultId)
  ];
  return filterUserWslDistros(ordered.map(({ distro }) => distro));
}
var listOutputLost = false;
function registeredWhenListedNone(registered) {
  listOutputLost ||= registered.length > 0;
  return registered;
}
async function listedOrRegisteredWslDistros(listed) {
  if (listed.length > 0) {
    return listed;
  }
  try {
    return registeredWhenListedNone(registeredUserWslDistros(await readLxssRegistry()));
  } catch {
    return [];
  }
}
function isWslListOutputLost() {
  return listOutputLost;
}
function runningWhenListedNone(registered, timeoutMs) {
  return listOutputLost ? listRunningWslDistrosViaConsole(registered, timeoutMs) : Promise.resolve([]);
}

// src/main/wsl/discovery/wsl-running-distro-cache.ts
var cache = null;
var cacheStartedAt = -Infinity;
var retryAfterMs = 0;
var failureStreak = 0;
var backoffBypassed = false;
var inFlightProbe = null;
var inFlightStartedAt = 0;
var chainedProbe = null;
var stopListeners = /* @__PURE__ */ new Set();
function onRunningWslDistrosStopped(listener) {
  stopListeners.add(listener);
  return () => stopListeners.delete(listener);
}
function notifyStopped(previous, running) {
  if (!previous || stopListeners.size === 0) {
    return;
  }
  const current = new Set(running.map((distro) => distro.toLowerCase()));
  const stopped = previous.filter((distro) => !current.has(distro.toLowerCase()));
  if (stopped.length === 0) {
    return;
  }
  for (const listener of stopListeners) {
    try {
      listener(stopped, running);
    } catch (error) {
      console.warn("[wsl] running-distro stop listener failed", error);
    }
  }
}
var confirmedObservationListeners = /* @__PURE__ */ new Set();
function onConfirmedRunningWslDistros(listener) {
  confirmedObservationListeners.add(listener);
  return () => {
    confirmedObservationListeners.delete(listener);
  };
}
function notifyConfirmedObservation(distros, probeStartedAt) {
  for (const listener of confirmedObservationListeners) {
    try {
      listener(distros, probeStartedAt);
    } catch (error) {
      console.warn("[wsl] running-distro listener failed", error);
    }
  }
}
function armRetryAfterFailure() {
  const now = Date.now();
  if (now < retryAfterMs) {
    return;
  }
  failureStreak += 1;
  retryAfterMs = now + wslDistroListRetryDelayMs(failureStreak);
  backoffBypassed = false;
}
async function resolveRunningWslDistros(probe, options = {}) {
  const observation = await observeRunningWslDistros(
    probe,
    options.startedAfter,
    options.bypassFailureBackoff
  );
  if (options.requireConfirmed && !observation.confirmed) {
    throw new Error("WSL running-distro discovery is unavailable. Retry when WSL is reachable.");
  }
  return observation.distros;
}
function observeRunningWslDistros(probe, startedAfter, bypassFailureBackoff = false) {
  if (startedAfter !== void 0 && cache && cacheStartedAt > startedAfter) {
    return Promise.resolve({ distros: cache, confirmed: true });
  }
  if (inFlightProbe && (startedAfter === void 0 || inFlightStartedAt > startedAfter)) {
    return inFlightProbe;
  }
  if (inFlightProbe) {
    chainedProbe ??= inFlightProbe.then(() => {
      chainedProbe = null;
      return observeRunningWslDistros(probe);
    });
    return chainedProbe;
  }
  if (Date.now() < retryAfterMs) {
    if (!bypassFailureBackoff || backoffBypassed) {
      return Promise.resolve({ distros: cache ?? [], confirmed: false });
    }
    backoffBypassed = true;
  }
  const startedAt = performance.now();
  inFlightStartedAt = startedAt;
  const result = probe().catch((error) => {
    if (isIncompleteChildOutput(error)) {
      return probe();
    }
    throw error;
  }).then((distros) => {
    const previous = cache;
    cache = distros;
    cacheStartedAt = startedAt;
    retryAfterMs = 0;
    failureStreak = 0;
    backoffBypassed = false;
    notifyStopped(previous, distros);
    notifyConfirmedObservation(distros, startedAt);
    return { distros, confirmed: true };
  }).catch((error) => {
    armRetryAfterFailure();
    console.warn("[wsl] running-distro probe failed; falling back to last-known-good list", error);
    return { distros: cache ?? [], confirmed: false };
  }).finally(() => {
    if (inFlightProbe === result) {
      inFlightProbe = null;
    }
  });
  inFlightProbe = result;
  return result;
}
function peekConfirmedRunningWslDistros() {
  return cache;
}
function peekConfirmedRunningWslDistrosObservation() {
  return cache ? { distros: cache, probeStartedAt: cacheStartedAt } : null;
}

// src/main/wsl/discovery/wsl-forgotten-distros.ts
var RECHECK_INTERVAL_MS = 6e4;
var forgotten = /* @__PURE__ */ new Set();
var lastCheckedAt = 0;
var keyOf = (distro) => distro.trim().toLowerCase();
function takeForgottenWslDistroRecheck(now = Date.now()) {
  if (forgotten.size === 0 || now - lastCheckedAt < RECHECK_INTERVAL_MS) {
    return false;
  }
  lastCheckedAt = now;
  return true;
}
function settleForgottenWslDistros(listed) {
  for (const distro of listed) {
    forgotten.delete(keyOf(distro));
  }
}

// src/main/wsl/discovery/distro-catalog.ts
var RUNNING_LIST_START_ALLOWANCE_MS = 1e4;
var wslDistroCache = null;
var wslDistroListInFlight = null;
var wslDistroListRetryAfterMs = 0;
var wslDistroListEmptyStreak = 0;
var wslDistroProbeSequence = 0;
var wslDistroCacheSequence = 0;
var wslInstallationAbsent = false;
function rememberWslInstallationAbsent() {
  wslInstallationAbsent = true;
  wslDistroCache = [];
  wslDistroListRetryAfterMs = 0;
  return wslDistroCache;
}
function armWslDistroListRetry() {
  const now = Date.now();
  if (now < wslDistroListRetryAfterMs) {
    return;
  }
  wslDistroListEmptyStreak += 1;
  wslDistroListRetryAfterMs = now + wslDistroListRetryDelayMs(wslDistroListEmptyStreak);
}
function cacheWslDistroList(rawDistros, probeSequence) {
  const userDistros = filterUserWslDistros(rawDistros);
  if (probeSequence < wslDistroCacheSequence && (userDistros.length === 0 || (wslDistroCache?.length ?? 0) > 0)) {
    return wslDistroCache ?? [];
  }
  if (userDistros.length === 0 && wslDistroCache !== null && wslDistroCache.length > 0) {
    return wslDistroCache;
  }
  wslDistroCacheSequence = probeSequence;
  settleForgottenWslDistros(userDistros);
  const changed = wslDistroCache?.join("\0") !== userDistros.join("\0");
  wslDistroCache = userDistros;
  if (userDistros.length > 0) {
    dropStaleWslAvailabilityFailure();
  }
  if (changed) {
    notifyWslDiscoveryChanged();
  }
  if (wslDistroCache.length === 0) {
    armWslDistroListRetry();
  }
  return wslDistroCache;
}
function shouldReuseCachedWslDistros() {
  return wslDistroCache !== null && (wslDistroCache.length > 0 || Date.now() < wslDistroListRetryAfterMs);
}
async function listWslDistrosAsync() {
  if (wslInstallationAbsent) {
    return wslDistroCache ?? [];
  }
  const recheck = takeForgottenWslDistroRecheck();
  if (wslDistroCache !== null && wslDistroCache.length > 0 && !recheck) {
    return wslDistroCache;
  }
  if (wslDistroListInFlight) {
    return wslDistroListInFlight;
  }
  if (shouldReuseCachedWslDistros() && !recheck) {
    return wslDistroCache ?? [];
  }
  if (process.platform !== "win32") {
    wslDistroCache = [];
    return wslDistroCache;
  }
  if (Date.now() < wslDistroListRetryAfterMs) {
    return wslDistroCache ?? [];
  }
  const probeSequence = ++wslDistroProbeSequence;
  const probe = readWslInstallation().then((installed2) => {
    if (installed2 === "absent") {
      return rememberWslInstallationAbsent();
    }
    return runWslExe(
      ["--list", "--quiet"],
      void 0,
      WSL_PROBE_TIMEOUT_MS,
      (probe2) => runWslListProbe(probe2)
    ).then(
      async (output) => cacheWslDistroList(
        await listedOrRegisteredWslDistros(parseWslDistros(output)),
        probeSequence
      )
    );
  }).catch(() => {
    armWslDistroListRetry();
    return wslDistroCache ?? [];
  }).finally(() => {
    if (wslDistroListInFlight === probe) {
      wslDistroListInFlight = null;
    }
  });
  wslDistroListInFlight = probe;
  return probe;
}
async function listRunningWslDistrosAsync(options = {}) {
  if (process.platform !== "win32") {
    return [];
  }
  if (peekWslInstallation() !== "present" && await readWslInstallation() === "absent") {
    return [];
  }
  return resolveRunningWslDistros(
    () => (
      // A host known to lose redirected list output goes straight to the console.
      isWslListOutputLost() ? runningFromList("") : runWslExe(
        ["--list", "--running", "--quiet"],
        { ...process.env, WSL_UTF8: "1" },
        WSL_PROBE_TIMEOUT_MS,
        (probe) => runWslListProbe(probe, RUNNING_LIST_START_ALLOWANCE_MS)
      ).then(runningFromList)
    ),
    options
  );
}
async function runningFromList(output) {
  const listed = parseWslDistros(output);
  if (listed.length > 0) {
    return filterUserWslDistros(listed);
  }
  return runningWhenListedNone(await listWslDistrosAsync(), WSL_PROBE_TIMEOUT_MS);
}

// src/main/wsl/discovery/wsl-default-distro.ts
var import_node_async_hooks5 = require("node:async_hooks");
var pinned = new import_node_async_hooks5.AsyncLocalStorage();

// src/main/wsl/discovery/wsl-user-act-scope.ts
var import_node_async_hooks6 = require("node:async_hooks");
var userActScope = new import_node_async_hooks6.AsyncLocalStorage();
function distroKey2(distro) {
  return distro.trim().toLowerCase();
}
function isWslUserActFor(distro) {
  const scope = userActScope.getStore();
  return scope?.active === true && scope.distros.has(distroKey2(distro));
}
function outsideWslUserAct(work) {
  return userActScope.exit(work);
}

// src/main/wsl/discovery/wsl-distro-stop-window.ts
var WSL_STOP_SETTLE_MS = 500;
var WSL_STOP_CONFIRM_MS = 5e3;
var WSL_STOP_CONFIRM_MAX_WAIT_MS = 15e3;
var mayHaveStoppedAt = /* @__PURE__ */ new Map();
var suspectedStopAt = /* @__PURE__ */ new Map();
var wokenAt = /* @__PURE__ */ new Map();
var wakeActStartedAt = /* @__PURE__ */ new Map();
var stopSeenAt = /* @__PURE__ */ new Map();
function wslStopWindowKey(distro) {
  return distro.trim().toLowerCase();
}
function recordWslDistroMayHaveStopped(distro, { seen = false, shellExit = false } = {}) {
  const key2 = wslStopWindowKey(distro);
  const now = performance.now();
  mayHaveStoppedAt.set(key2, now);
  if (!shellExit) {
    suspectedStopAt.set(key2, now);
  }
  if (seen) {
    stopSeenAt.set(key2, now);
  }
}
function recordWslRunningListObserved(distros, probeStartedAt) {
  const listed = new Set(distros.map(wslStopWindowKey));
  for (const [key2, stoppedAt] of mayHaveStoppedAt) {
    if (probeStartedAt >= stoppedAt && !listed.has(key2)) {
      stopSeenAt.set(key2, stoppedAt);
    }
  }
}
function recordWslDistroWoken(distro, actStartedAt) {
  const key2 = wslStopWindowKey(distro);
  wokenAt.set(key2, performance.now());
  if (actStartedAt !== void 0) {
    wakeActStartedAt.set(key2, Math.max(actStartedAt, wakeActStartedAt.get(key2) ?? -Infinity));
  }
}
function wslDistroWakeActStartedAt(distro) {
  return wakeActStartedAt.get(wslStopWindowKey(distro)) ?? -Infinity;
}
function wslDistroWokenAt(distro) {
  return wokenAt.get(wslStopWindowKey(distro)) ?? -Infinity;
}
function wslStopSettleFloor(distro) {
  const stoppedAt = mayHaveStoppedAt.get(wslStopWindowKey(distro));
  return stoppedAt === void 0 ? -Infinity : stoppedAt + WSL_STOP_SETTLE_MS;
}
function settledWslRunningFloor(distro) {
  return Math.max(wslStopSettleFloor(distro), wslDistroWokenAt(distro));
}
function wslStopConfirmFloor(distro) {
  const key2 = wslStopWindowKey(distro);
  const stoppedAt = suspectedStopAt.get(key2);
  if (stoppedAt === void 0 || wslDistroWakeActStartedAt(distro) >= stoppedAt || (stopSeenAt.get(key2) ?? -1) >= stoppedAt) {
    return -Infinity;
  }
  return Math.max(stoppedAt + WSL_STOP_CONFIRM_MS, wslDistroWokenAt(distro));
}
function wslRunningProofFloor(distro) {
  return Math.max(wslStopSettleFloor(distro), wslStopConfirmFloor(distro));
}
function confirmedWslRunningFloor(distro) {
  return Math.max(settledWslRunningFloor(distro), wslStopConfirmFloor(distro));
}
async function sleepUntilPerformanceTime(at) {
  while (performance.now() < at) {
    await new Promise((resolve8) => setTimeout(resolve8, Math.ceil(at - performance.now())));
  }
}

// src/main/wsl/discovery/wsl-background-distro-gate.ts
var unsubscribeStops = null;
var unsubscribeObserved = null;
function distroKey3(distro) {
  return distro.trim().toLowerCase();
}
async function readConfirmedRunningWslDistros(options = {}) {
  try {
    return {
      status: "confirmed",
      distros: await listRunningWslDistrosAsync({ requireConfirmed: true, ...options })
    };
  } catch {
    return { status: "unavailable" };
  }
}
var noteListeners = /* @__PURE__ */ new Set();
function ensureStopSubscription() {
  unsubscribeObserved ??= onConfirmedRunningWslDistros(recordWslRunningListObserved);
  unsubscribeStops ??= onRunningWslDistrosStopped((stopped) => {
    for (const candidate of stopped) {
      recordWslDistroMayHaveStopped(candidate, { seen: true });
      notifyGateNoteListeners({ kind: "stopped", distro: candidate, seen: true });
    }
  });
}
function onWslDistroGateNote(listener) {
  ensureStopSubscription();
  noteListeners.add(listener);
  return () => noteListeners.delete(listener);
}
function notifyGateNoteListeners(note) {
  outsideWslUserAct(() => {
    for (const listener of noteListeners) {
      listener(note);
    }
  });
}
function noteWslDistroWoken(distro, actStartedAt) {
  recordWslDistroWoken(distro, actStartedAt);
  notifyGateNoteListeners({ kind: "woken", distro });
}
function noteWslDistroLaunched(distro) {
  const running = peekConfirmedRunningWslDistros();
  if (running && !running.some((candidate) => distroKey3(candidate) === distroKey3(distro))) {
    noteWslDistroWoken(distro);
  }
}
onWslDistroLaunchSignal(noteWslDistroLaunched);
function wasWslDistroWokenSince(distro, since) {
  return wslDistroWokenAt(distro) >= since;
}
async function settledWslRunningReadAnchor(distro, startedAfter) {
  ensureStopSubscription();
  const floor = settledWslRunningFloor(distro);
  const requested = startedAfter === void 0 ? void 0 : Math.min(startedAfter, performance.now() + WSL_STOP_SETTLE_MS);
  const anchor = floor === -Infinity ? requested : Math.max(requested ?? -Infinity, floor);
  await sleepUntilPerformanceTime(anchor ?? -Infinity);
  return anchor;
}
async function confirmWslRunningReadAnchor(distro, anchor, waitUntil = Infinity) {
  const floor = wslRunningProofFloor(distro);
  if (floor <= (anchor ?? -Infinity)) {
    return void 0;
  }
  if (floor > waitUntil) {
    return "capped";
  }
  await sleepUntilPerformanceTime(floor);
  return floor;
}
function namesDistro(read2, distro) {
  return read2.status === "confirmed" && read2.distros.some((candidate) => distroKey3(candidate) === distroKey3(distro));
}
function runningProofSince(distro, startedAfter) {
  const observation = peekConfirmedRunningWslDistrosObservation();
  if (startedAfter === void 0 || observation === null || observation.probeStartedAt < Math.max(startedAfter, wslRunningProofFloor(distro)) || !observation.distros.some((candidate) => distroKey3(candidate) === distroKey3(distro))) {
    return null;
  }
  return observation.distros;
}
async function readConfirmingRunning(distro, startedAfter, read2) {
  const proof = runningProofSince(distro, startedAfter);
  if (proof) {
    return { status: "confirmed", distros: [...proof] };
  }
  let anchor = await settledWslRunningReadAnchor(distro, startedAfter);
  let running = await read2(anchor);
  const waitUntil = performance.now() + WSL_STOP_CONFIRM_MAX_WAIT_MS;
  while (namesDistro(running, distro)) {
    const confirmAnchor = await confirmWslRunningReadAnchor(distro, anchor, waitUntil);
    if (confirmAnchor === "capped") {
      return { status: "unavailable" };
    }
    if (confirmAnchor === void 0) {
      break;
    }
    anchor = confirmAnchor;
    running = await read2(anchor);
  }
  return running;
}
function wasWslDistroLastSeenRunningSettled(distro, options = {}) {
  const observation = peekConfirmedRunningWslDistrosObservation();
  return observation !== null && observation.probeStartedAt >= confirmedWslRunningFloor(distro) && (options.maxAgeMs === void 0 || performance.now() - observation.probeStartedAt <= options.maxAgeMs) && observation.distros.some((candidate) => distroKey3(candidate) === distroKey3(distro));
}
async function readWslDistroRunningState(distro, options = {}) {
  const read2 = await readConfirmingRunning(distro, options.startedAfter, async (startedAfter) => {
    const first = await readConfirmedRunningWslDistros({ startedAfter });
    return first.status === "unavailable" && options.retryUnverifiable ? readConfirmedRunningWslDistros({ startedAfter, bypassFailureBackoff: true }) : first;
  });
  if (read2.status === "unavailable") {
    return "unverifiable";
  }
  return namesDistro(read2, distro) ? "running" : "stopped";
}

// src/main/wsl/filesystem/wsl-automount-root.ts
var READ_TIMEOUT_MS = 5e3;
var COLD_READ_TIMEOUT_MS = 6e4;
var WSL_AUTOMOUNT_WAKE_REREAD_INTERVAL_MS = 5 * 6e4;
var readSinceStart = /* @__PURE__ */ new Set();
var readAt = /* @__PURE__ */ new Map();
var pending2 = /* @__PURE__ */ new Map();
var stopCounts = /* @__PURE__ */ new Map();
var FAILED_READ_RETRY_MS = 1e4;
var failedAt = /* @__PURE__ */ new Map();
function recentlyFailed(key2) {
  const failed = failedAt.get(key2);
  return failed !== void 0 && performance.now() - failed < FAILED_READ_RETRY_MS;
}
function startRead(distro, read2) {
  const key2 = distroKey(distro);
  const stopCount = stopCounts.get(key2) ?? 0;
  const reading = read2(distro).catch(() => null).then((root) => {
    if ((stopCounts.get(key2) ?? 0) !== stopCount) {
      return true;
    }
    if (!root) {
      failedAt.set(key2, performance.now());
      return false;
    }
    failedAt.delete(key2);
    readSinceStart.add(key2);
    readAt.set(key2, performance.now());
    const previous = wslAutomountRoots.get(key2) ?? DEFAULT_WSL_AUTOMOUNT_ROOT;
    if (root !== previous) {
      if (root === DEFAULT_WSL_AUTOMOUNT_ROOT) {
        wslAutomountRoots.delete(key2);
      } else {
        wslAutomountRoots.set(key2, root);
      }
      notifyWslAutomountRootsChanged();
    }
    return false;
  }).finally(() => pending2.delete(key2));
  pending2.set(key2, reading);
  return reading;
}
function settleWslAutomountRoot(distro, options = {}) {
  const key2 = distroKey(distro);
  if (readSinceStart.has(key2)) {
    return null;
  }
  const read2 = options.read ?? ((name) => readWslAutomountRoot(name, COLD_READ_TIMEOUT_MS));
  const readOnce = async () => {
    if (recentlyFailed(key2)) {
      return false;
    }
    await options.admit?.();
    if (readSinceStart.has(key2) || recentlyFailed(key2)) {
      return false;
    }
    return waitForPromiseWithSignal(pending2.get(key2) ?? startRead(distro, read2), options.signal);
  };
  return (async () => {
    if (await readOnce() && !readSinceStart.has(key2)) {
      await readOnce();
    }
    if (!readSinceStart.has(key2)) {
      throw new Error(
        `Orca couldn't read where WSL distro ${distro} mounts Windows drives. Try again in a moment.`
      );
    }
  })();
}
async function readWslAutomountRoot(distro, timeoutMs = READ_TIMEOUT_MS) {
  const fence = buildPosixStdoutFence("wslpath -u 'C:\\'", "WSL");
  const result = await (0, import_process_host14.runProcess)({
    program: resolveWslExecutablePath(),
    args: buildWslExecArgs(distro, ["sh", "-c", fence.command]),
    env: { ...process.env, WSL_UTF8: "1" },
    cwd: resolveWslInteropSpawnCwd(),
    timeoutMs,
    maxOutputBytes: 4096
  });
  if (result.timedOut || result.code !== 0) {
    return null;
  }
  return parseWslAutomountRoot(fence.readStdout(result.stdout));
}

// src/main/orcad/diagnostics/orcad-host-unavailable.ts
var ORCAD_WINDOWS_LAUNCH_REFUSED_CODE = "orcad_windows_launch_refused";
var ORCAD_WINDOWS_COMMAND_LINE_UNSAFE_CODE = "orcad_windows_command_line_unsafe";
var UNAVAILABLE_BY_DEFERRAL_CODE = {
  orcad_candidate_preflight_failed: "native_preflight",
  orcad_activation_pty_self_test_failed: "native_preflight",
  [ORCAD_WINDOWS_LAUNCH_REFUSED_CODE]: "unsupported_host",
  [ORCAD_WINDOWS_COMMAND_LINE_UNSAFE_CODE]: "unsupported_host"
};

// src/shared/node-runtime/node-runtime-pin.ts
var COMPAT_SERVER_TARGET_BASES = {
  "linux-x64-glibc217": "linux-x64-glibc"
};

// src/main/ssh/remote-exec/ssh-posix-command-wrapper.ts
var REMOTE_COMMAND_STDIN_INCOMPLETE_EXIT = 99;
var REMOTE_COMMAND_STDIN_INCOMPLETE = "ORCA_COMMAND_STDIN_INCOMPLETE";
var POSIX_STDIN_COMMAND_SCRIPT = `c=$(head -c "$1"; printf .); c=\${c%.}; [ "$(printf %s "$c" | wc -c | tr -d ' ')" = "$1" ] || { echo ${REMOTE_COMMAND_STDIN_INCOMPLETE} >&2; exit ${REMOTE_COMMAND_STDIN_INCOMPLETE_EXIT}; }; exec /bin/sh -c "$c" </dev/null`;

// src/main/ssh/remote-exec/remote-exec-command.ts
var MAX_EXEC_OUTPUT_CHARS = 1024 * 1024;

// src/main/managed-server/install/pinned-runtime-host-target.ts
var COMPAT_NODE_RUNTIMES = [
  {
    runtimeTarget: "linux-x64-glibc217",
    hostTarget: COMPAT_SERVER_TARGET_BASES["linux-x64-glibc217"],
    glibcFloor: { major: 2, minor: 17 }
  }
];

// src/shared/remote-runtime/wsl-hosts/wsl-host-failure-copy.ts
function wslSetVersion2Command(distro) {
  return `wsl --set-version ${/^[\w.-]+$/.test(distro) ? distro : `"${distro}"`} 2`;
}

// src/shared/terminal/pty/lifecycle/wsl-distro-not-found-output.ts
var DISTRO_NOT_FOUND = /WSL_E_DISTRO_NOT_FOUND|There is no distribution with the supplied name/i;
function isWslDistroNotFoundText(text) {
  return DISTRO_NOT_FOUND.test(text);
}

// src/main/wsl/discovery/wsl-distro-unsupported.ts
function isWslDistroNotFoundFailure(error) {
  return error instanceof Error && isWslDistroNotFoundText(error.message);
}

// src/main/git/command-runner/host-routing/local-git-runtime-route.ts
var router = null;
var backgroundGate = null;
var WINDOWS_DRIVE_PATH2 = /^[A-Za-z]:[\\/]/;
function routeLocalGitOptions(options) {
  if (!router || process.platform !== "win32" || options.wslDistro || options.hostGit || !WINDOWS_DRIVE_PATH2.test(options.cwd)) {
    return options;
  }
  const wslDistro = router(options.cwd);
  return wslDistro ? { ...options, wslDistro } : options;
}
function localGitRuntimeDistro(cwd) {
  return routeLocalGitOptions({ cwd }).wslDistro;
}
var WslGitSkippedError = class extends Error {
  constructor(distro, reason) {
    super(
      reason === "distro-missing" ? `WSL distro ${distro} is not installed, so its Git can't run.` : `WSL distro ${distro} is stopped; background Git waits until it runs.`
    );
    this.distro = distro;
    this.reason = reason;
    this.name = "WslGitSkippedError";
  }
  distro;
  reason;
};
var MISSING_DISTRO_TTL_MS = 3e4;
var missingUntil = /* @__PURE__ */ new Map();
function distroKey4(distro) {
  return distro.trim().toLowerCase();
}
function admitWslGit(options, now = Date.now()) {
  const distro = options.wslDistro;
  if (!distro || !router) {
    return null;
  }
  const until = missingUntil.get(distroKey4(distro));
  if (until !== void 0 && until > now) {
    return Promise.reject(new WslGitSkippedError(distro, "distro-missing"));
  }
  const gate = backgroundGate;
  if (options.admissionTier !== "background" || !gate || !WINDOWS_DRIVE_PATH2.test(options.cwd) || router.isLegacyGitFolder?.(options.cwd) === true) {
    return null;
  }
  return gate.isRunning(distro).then((running) => {
    if (!running) {
      throw new WslGitSkippedError(distro, "distro-stopped");
    }
    const since = performance.now();
    return () => {
      if (gate.mayHaveStoppedSince(distro, since)) {
        throw new WslGitSkippedError(distro, "distro-stopped");
      }
    };
  });
}
function noteWslGitFailure(options, error, now = Date.now()) {
  if (router && options.wslDistro && isWslDistroNotFoundFailure(error)) {
    missingUntil.set(distroKey4(options.wslDistro), now + MISSING_DISTRO_TTL_MS);
  }
}
function runAdmittedWslGit(options, runGit) {
  const run = () => {
    try {
      throwIfWslStopTripped();
    } catch (error) {
      return Promise.reject(error);
    }
    return runGit();
  };
  if (!router) {
    return run();
  }
  const admission = admitWslGit(options);
  const started = admission ? admission.then((unlessStopped) => withWslStopTripwire(unlessStopped, run)) : run();
  return started.catch((error) => {
    noteWslGitFailure(options, error);
    throw error;
  });
}

// src/main/wsl/host-lifecycle/wsl-bridge-offline.ts
var import_node_async_hooks7 = require("node:async_hooks");

// src/shared/wsl-move/wsl-mapped-drive-share-path.ts
var WSL_MAPPED_DRIVE_ABSOLUTE = /^([A-Za-z]):[\\/]([\s\S]*)$/;
var slashed = (path6) => path6.replace(/[\\/]+/g, "/").replace(/\/$/, "");
function isOnWslMappedDrive(path6, drive) {
  const letter = WSL_MAPPED_DRIVE_ABSOLUTE.exec(path6)?.[1].toUpperCase();
  if (letter !== drive.letter.toUpperCase()) {
    return false;
  }
  if (drive.folder === void 0) {
    return true;
  }
  const target = slashed(path6).toLowerCase();
  const folder = slashed(drive.folder).toLowerCase();
  return (target === folder || target.startsWith(`${folder}/`)) && !target.split("/").includes("..");
}
function wslMappedDrivePathToShare(value, drive) {
  const match = WSL_MAPPED_DRIVE_ABSOLUTE.exec(value);
  if (!match || !isOnWslMappedDrive(value, drive)) {
    return null;
  }
  const segments = [];
  for (const segment of match[2].split(/[\\/]+/)) {
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (segments.pop() === void 0) {
        return null;
      }
      continue;
    }
    segments.push(segment);
  }
  const share = drive.share.replace(/[\\/]+$/, "");
  return segments.length > 0 ? `${share}\\${segments.join("\\")}` : share;
}

// src/main/wsl/filesystem/wsl-mapped-drive-gate-checks.ts
var installed = null;
function recheckWslMappedDriveFromGate(path6) {
  installed?.recheckInBackground(path6);
}
async function confirmWslMappedDriveLetterFromGate(path6) {
  await installed?.confirmWslLetter(path6);
}
async function reverifyWslMappedDriveFromGate(path6) {
  await installed?.reverify(path6);
}

// src/main/wsl/filesystem/wsl-mapped-drive-last-known-read.ts
var lastKnownWslMappedDrives = /* @__PURE__ */ new Map();
var lastKnown = lastKnownWslMappedDrives;
var heldWslMappedDrives = /* @__PURE__ */ new Set();
function isWslMappedDriveHeld(path6) {
  const letter = /^([A-Za-z]):(?:[\\/]|$)/.exec(path6)?.[1];
  return letter !== void 0 && heldWslMappedDrives.has(letter.toUpperCase());
}
function isGuessedWslMappedDriveAnswer({ share, lookup }) {
  return share !== null && lookup === "failed";
}
function isWslShare(share) {
  return share !== null && parseWslUncPath(share) !== null;
}
function wslMappedDriveLastKnownShare(letter, maxAgeMs = Number.POSITIVE_INFINITY, now = Date.now()) {
  const known = lastKnown.get(letter.toUpperCase());
  return known && !isGuessedWslMappedDriveAnswer(known) && known.at <= now && now - known.at < maxAgeMs ? { share: known.share, lookup: known.lookup } : null;
}
function wslMappedDriveLastKnownWslShare(letter) {
  const share = lastKnown.get(letter.toUpperCase())?.share ?? null;
  return isWslShare(share) ? share : null;
}
function wslMappedDriveLetterForCheck(path6) {
  const letter = /^([A-Za-z]):(?:[\\/]|$)/.exec(path6)?.[1]?.toUpperCase() ?? null;
  return letter === systemDriveLetter() ? null : letter;
}
function systemDriveLetter() {
  return /^([A-Za-z]):$/.exec(process.env.SystemDrive ?? "")?.[1]?.toUpperCase() ?? "C";
}
function wslMappedDriveDistroForPath(path6) {
  if (process.platform !== "win32" || lastKnown.size === 0) {
    return null;
  }
  const letter = /^([A-Za-z]):(?:[\\/]|$)/.exec(path6)?.[1];
  const share = letter ? lastKnown.get(letter.toUpperCase())?.share ?? null : null;
  return share ? parseWslUncPath(share)?.distro ?? null : null;
}

// src/shared/worktree/id.ts
var FOLDER_WORKSPACE_INSTANCE_SEPARATOR = "::workspace:";
var FOLDER_WORKSPACE_INSTANCE_SUFFIX = new RegExp(
  `${FOLDER_WORKSPACE_INSTANCE_SEPARATOR.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[0-9a-f-]{36}$`
);

// src/shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal.ts
var WSL_BRIDGE_OFFLINE_CODE = "WSL_BRIDGE_OFFLINE";
var DRIVE_MARK = "(windows-drive)";
var DRIVE_PROJECT_MARK = "(drive-project-workspace)";
function wslBridgeOfflineMessage(distro, drive = false, driveProject = false) {
  if (driveProject && !drive) {
    return `${WSL_BRIDGE_OFFLINE_CODE} '${distro}' ${DRIVE_PROJECT_MARK}: this workspace is inside WSL, which Orca no longer opens from Windows. Remove it from Orca (its files stay in WSL), or open it from a WSL terminal.`;
  }
  return drive ? `${WSL_BRIDGE_OFFLINE_CODE} '${distro}' ${DRIVE_MARK}: Windows-drive projects opened through this WSL distro are offline. Open them at their Windows drive path, or remove them from Orca.` : `${WSL_BRIDGE_OFFLINE_CODE} '${distro}': projects in this WSL distro opened from Windows are offline. Move them to the ${distro} host, or remove them from Orca. If ${distro} uses WSL 1, convert it first: ${wslSetVersion2Command(distro)}`;
}
var escapeMark = (mark) => mark.replace(/[()]/g, "\\$&");
var BRIDGE_OFFLINE_REFUSAL = new RegExp(
  `${WSL_BRIDGE_OFFLINE_CODE} '([^']+)'(?: (${escapeMark(DRIVE_MARK)}|${escapeMark(DRIVE_PROJECT_MARK)}))?`
);
var BRIDGE_OFFLINE_LEAD = new RegExp(`${BRIDGE_OFFLINE_REFUSAL.source}: (.)`);

// src/main/wsl/host-lifecycle/wsl-bridge-offline.ts
var offline = false;
var tellBackOnline = null;
var stillAllowed = null;
var projectRoots = null;
var cachedRoots = null;
var ROOTS_TTL_MS = 2e3;
function noteWslBridgeOffline(on, whileAllowed = null) {
  const lifted = offline && !on;
  offline = on;
  stillAllowed = on ? whileAllowed : null;
  if (lifted) {
    tellBackOnline?.();
  }
}
function wslBridgeOffline() {
  if (offline && stillAllowed && !stillAllowed()) {
    noteWslBridgeOffline(false);
  }
  return offline && process.platform === "win32";
}
var moveScope = new import_node_async_hooks7.AsyncLocalStorage();
function pathKey(path6) {
  const unc = parseWslUncPath(path6);
  const spelled = unc ? toWindowsWslUncPath(unc.linuxPath, unc.distro) : path6;
  return spelled.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}
function bridgeDistroOf(path6) {
  const unc = wslUncPathSubject(path6);
  if (unc) {
    return { ...unc, key: pathKey(path6), sharePath: path6 };
  }
  const letter = /^([A-Za-z]):[\\/]/.exec(path6)?.[1];
  const share = letter ? wslMappedDriveLastKnownWslShare(letter) : null;
  const shared3 = letter && share ? wslMappedDrivePathToShare(path6, { letter, share }) : null;
  const distro = shared3 ? wslHostMovableDistroOfPath(shared3) : null;
  return distro && shared3 ? { distro, drive: false, key: pathKey(shared3), sharePath: shared3 } : null;
}
function rootKeys() {
  const now = performance.now();
  if (!cachedRoots || now - cachedRoots.at > ROOTS_TTL_MS) {
    let roots = [];
    try {
      roots = projectRoots?.() ?? [];
    } catch {
    }
    cachedRoots = {
      at: now,
      keys: roots.flatMap((root) => {
        const path6 = typeof root === "string" ? root : root.path;
        const bridge = bridgeDistroOf(path6);
        const driveProject = typeof root !== "string" && root.driveProject;
        return bridge ? [{ key: bridge.key, drive: bridge.drive, driveProject }] : [];
      })
    };
  }
  return cachedRoots.keys;
}
function wslBridgeOfflineSubjectOfPath(path6) {
  if (!path6 || !wslBridgeOffline() || moveScope.getStore()) {
    return null;
  }
  const bridge = bridgeDistroOf(path6);
  if (!bridge) {
    return null;
  }
  const { key: key2 } = bridge;
  const covering = rootKeys().filter(
    (root) => root.drive === bridge.drive && (key2 === root.key || key2.startsWith(`${root.key}\\`))
  );
  if (covering.length === 0) {
    return null;
  }
  return covering.every((root) => root.driveProject) ? { distro: bridge.distro, drive: bridge.drive, driveProject: true } : { distro: bridge.distro, drive: bridge.drive };
}
var WslBridgeOfflineError = class extends Error {
  constructor(distro, drive = false, driveProject = false) {
    super(wslBridgeOfflineMessage(distro, drive, driveProject));
    this.distro = distro;
    this.drive = drive;
    this.driveProject = driveProject;
    this.name = "WslBridgeOfflineError";
  }
  distro;
  drive;
  driveProject;
  code = WSL_BRIDGE_OFFLINE_CODE;
};
function assertWslBridgePathOnline(path6) {
  const subject = wslBridgeOfflineSubjectOfPath(path6);
  if (subject) {
    throw new WslBridgeOfflineError(subject.distro, subject.drive, subject.driveProject);
  }
}

// src/main/git/command-runner/host-routing/wsl-drive-checkout-git-routing.ts
function pendingWslDriveCheckoutGitRouting(args, options) {
  assertWslBridgePathOnline(options.cwd);
  if (!isWslLinkedWorktreeGitRoutingCandidate(options.cwd, options.wslDistro)) {
    return null;
  }
  return (async () => {
    await prepareWslLinkedWorktreeGitRouting(options.cwd, options.wslDistro, {
      signal: options.signal
    });
    if (usesHostGitForWslLinkedWorktree(options.cwd, options.wslDistro)) {
      return;
    }
    if (options.wslDistro) {
      await settleWslAutomountRoot(options.wslDistro, {
        signal: options.signal,
        admit: () => admitWslGit(options)
      });
    }
    await pendingWslWindowsCheckoutGitConfig(args, options);
  })();
}

// src/main/git/command-runner/host-routing/wsl-host-failure.ts
function outputText(value) {
  if (typeof value === "string") {
    return value;
  }
  return Buffer.isBuffer(value) ? value.toString("utf8") : "";
}
function readWslHostFailureDiagnostic(error, command) {
  if (!command.wsl || !error || typeof error !== "object") {
    return null;
  }
  const { code, status, stdout, stderr } = error;
  const exitCode = typeof code === "number" ? code : typeof status === "number" ? status : null;
  if (!isWslHostFailureExitCode(exitCode) || outputText(stderr).trim().length > 0) {
    return null;
  }
  const diagnostic = readWslHostDiagnostic(outputText(stdout));
  return diagnostic.length > 0 ? diagnostic : "wsl.exe reported no diagnostic.";
}
function annotateWslHostFailure(error, command) {
  const diagnostic = readWslHostFailureDiagnostic(error, command);
  if (diagnostic === null || !(error instanceof Error) || !command.wsl) {
    return error;
  }
  const distro = command.wsl.distro;
  error.message = `wsl.exe host failure (distro "${distro}"): ${diagnostic}
${error.message}`;
  return Object.assign(error, { wslHostFailure: true, wslDistro: distro });
}
var WSL_SERVICE_UNEXPECTED = /Wsl\/Service\/E_UNEXPECTED\b/;
function isTransientWslFailure(error) {
  if (!error || typeof error !== "object" || !("wslHostFailure" in error)) {
    return false;
  }
  return error instanceof Error && WSL_SERVICE_UNEXPECTED.test(error.message);
}

// src/main/git/command-runner/process-capture/exec-file-capture.ts
var import_node_child_process2 = require("node:child_process");

// src/shared/workspace-layout/layout-fallback-counters.ts
var IS_RENDERER_PROCESS = typeof process === "undefined" || process.type === "renderer";

// src/main/diagnostics/main-thread-churn-probe.ts
var MAIN_THREAD_DIAGNOSTICS_ENV = "ORCA_MAIN_THREAD_DIAGNOSTICS";
function isMainThreadDiagnosticsEnabled(env = process.env) {
  return env[MAIN_THREAD_DIAGNOSTICS_ENV] === "1";
}
var GIT_VALUE_FLAGS = /* @__PURE__ */ new Set(["-C", "-c", "--git-dir", "--work-tree", "--exec-path"]);
var SUBCOMMAND_BINARIES = /* @__PURE__ */ new Set(["git", "gh", "glab"]);
function binaryName(command) {
  const leaf = command.split(/[\\/]/).pop() ?? command;
  return leaf.replace(/\.exe$/i, "").toLowerCase();
}
function classifySubprocessCommand(command, args) {
  let binary = binaryName(command);
  const rest = [...args];
  if (binary === "wsl") {
    while (rest.length > 0) {
      const arg = rest.shift();
      if (arg === "--" || arg === "--exec" || arg === "-e") {
        break;
      }
    }
    const unwrapped = rest.shift();
    if (!unwrapped) {
      return "wsl";
    }
    binary = binaryName(unwrapped);
  }
  if (!SUBCOMMAND_BINARIES.has(binary)) {
    return binary;
  }
  let subcommand = null;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!arg.startsWith("-")) {
      subcommand = arg;
      break;
    }
    if (binary === "git" && GIT_VALUE_FLAGS.has(arg)) {
      i++;
    }
  }
  if (!subcommand) {
    return binary;
  }
  return `${binary} ${subcommand.slice(0, 40)}`;
}
var spawnStatsByCommand = /* @__PURE__ */ new Map();
function recordSubprocessSpawn(command, args, blockMs) {
  if (!isMainThreadDiagnosticsEnabled()) {
    return;
  }
  const key2 = classifySubprocessCommand(command, args);
  const stats = spawnStatsByCommand.get(key2);
  if (stats) {
    stats.count++;
    stats.blockMsTotal += blockMs;
    stats.blockMsMax = Math.max(stats.blockMsMax, blockMs);
  } else {
    spawnStatsByCommand.set(key2, { count: 1, blockMsTotal: blockMs, blockMsMax: blockMs });
  }
}

// src/shared/process-streams/subprocess-stdin-write.ts
function endSubprocessStdin(stdin, input) {
  if (!stdin) {
    return;
  }
  stdin.once("error", () => {
  });
  stdin.end(input);
}

// src/main/git/command-runner/process-capture/exec-file-capture.ts
var import_posix_group_termination = __toESM(require_posix_group_termination());
var import_native_executable_resolution = __toESM(require_native_executable_resolution());
var import_native_process_spawn = __toESM(require_native_process_spawn());

// src/main/git/command-runner/process-capture/abort-error.ts
function createAbortError() {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

// src/main/git/command-runner/process-capture/spawned-command-tree-kill.ts
var import_node_child_process = require("node:child_process");
var import_windows_system_binary9 = __toESM(require_windows_system_binary());
var import_windows_tree_kill = __toESM(require_windows_tree_kill());

// src/main/git/command-runner/process-capture/abandoned-worker-group-termination.ts
var import_process_tree_termination = __toESM(require_process_tree_termination());
var ABANDONED_GROUP_FIRST_CHECK_MS = 1e3;
var ABANDONED_GROUP_MAX_CHECK_MS = 60 * 6e4;
function endAbandonedWorkerGroup(child, onWorkerLost, onTerminated, lifetimeEndsOnLoss) {
  onWorkerLost?.();
  const rootExited = child.exitCode !== null || child.signalCode !== null;
  if (child.ownedGroupTerminated || rootExited && !child.ownedGroupStopping) {
    onTerminated();
    return;
  }
  const group = child;
  const reportEnded = () => {
    if (!lifetimeEndsOnLoss) {
      onTerminated();
    }
  };
  const checkLater = (pid, delayMs) => {
    setTimeout(() => {
      void (0, import_process_tree_termination.posixProcessGroupQuiet)(pid).catch(() => false).then(
        (quiet) => quiet ? reportEnded() : checkLater(pid, Math.min(delayMs * 2, ABANDONED_GROUP_MAX_CHECK_MS))
      );
    }, delayMs).unref?.();
  };
  void (0, import_process_tree_termination.forceTerminateProcessTree)(group).catch(() => false).then((ended) => {
    if (ended) {
      reportEnded();
    } else if (!lifetimeEndsOnLoss && child.pid) {
      checkLater(child.pid, ABANDONED_GROUP_FIRST_CHECK_MS);
    }
  });
  if (lifetimeEndsOnLoss) {
    onTerminated();
  }
}

// src/main/windows/windows-process-table.ts
var import_node_fs5 = require("node:fs");

// src/shared/process-observation/tables/process-table-snapshot.ts
var HOST_IS_DARWIN = typeof process !== "undefined" && process.platform === "darwin";
var PS_MAX_BUFFER_BYTES = 32 * 1024 * 1024;
var PROCESS_TABLE_SNAPSHOT_MAX_STALENESS_MS = 500;
var ProcessTableCaptureError = class extends Error {
  constructor(reason) {
    super(`process table unreadable: ${reason}`);
    this.reason = reason;
    this.name = "ProcessTableCaptureError";
  }
  reason;
  code = "process_table_unreadable";
};

// src/shared/process-observation/tables/process-snapshot-cache.ts
var snapshotValue = (snapshot) => snapshot.value;
function createProcessTableSnapshotReader(deps) {
  const ttlMs = deps.ttlMs ?? PROCESS_TABLE_SNAPSHOT_MAX_STALENESS_MS;
  let cached2 = null;
  let expiryTimer = null;
  let lastUsedMs = 0;
  let inFlight3 = null;
  let inFlightCapturedAtMs = 0;
  let inFlightMode = null;
  let sequence = 0;
  let freshQueued = null;
  function armExpiry(next, delayMs) {
    expiryTimer = setTimeout(() => {
      expiryTimer = null;
      if (cached2 !== next) {
        return;
      }
      const remainingMs = ttlMs - (deps.now() - lastUsedMs);
      if (lastUsedMs > next.completedAtMs && remainingMs > 0 && remainingMs <= ttlMs) {
        armExpiry(next, remainingMs);
      } else {
        cached2 = null;
      }
    }, delayMs);
    expiryTimer.unref?.();
  }
  async function runSnapshot(mode = "poll") {
    let capturedAtMs = deps.now();
    inFlightCapturedAtMs = capturedAtMs;
    inFlightMode = mode;
    const promise = deps.runPs(mode, (atMs) => {
      capturedAtMs = Math.min(capturedAtMs, atMs);
      inFlightCapturedAtMs = capturedAtMs;
    }).then((value) => ({ value, capturedAtMs, completedAtMs: deps.now() }));
    inFlight3 = promise;
    try {
      const next = await promise;
      cached2 = next;
      lastUsedMs = next.completedAtMs;
      clearTimeout(expiryTimer ?? void 0);
      expiryTimer = null;
      if (ttlMs > 0 && Number.isFinite(ttlMs)) {
        armExpiry(next, ttlMs);
      }
      return next;
    } finally {
      if (inFlight3 === promise) {
        inFlight3 = null;
        inFlightMode = null;
      }
    }
  }
  async function getSnapshotEntry() {
    if (cached2 && deps.now() - cached2.completedAtMs < ttlMs) {
      return cached2;
    }
    if (inFlight3) {
      return inFlight3;
    }
    if (freshQueued) {
      return freshQueued.promise;
    }
    return runSnapshot();
  }
  async function getSnapshot() {
    return (await getSnapshotEntry()).value;
  }
  async function getSnapshotWithAge(afterMs, signal) {
    throwIfSignalAborted(signal);
    const { value, capturedAtMs } = await (afterMs === void 0 ? waitForPromiseWithSignal(getSnapshotEntry(), signal) : captureAfter(afterMs, signal));
    if (afterMs !== void 0 && capturedAtMs < afterMs) {
      throw new ProcessTableCaptureError("capture_before_request");
    }
    return { value, capturedAgeMs: Math.max(0, Math.ceil(deps.now() - capturedAtMs)) };
  }
  async function captureAfter(afterMs, signal) {
    signal?.throwIfAborted();
    if (cached2 && cached2.capturedAtMs >= afterMs) {
      lastUsedMs = deps.now();
      return cached2;
    }
    if (inFlight3 && inFlightMode === "after-boundary" && inFlightCapturedAtMs >= afterMs) {
      return waitForPromiseWithSignal(inFlight3, signal);
    }
    const prior = inFlight3 ?? freshQueued?.promise;
    if (prior) {
      await waitForPromiseWithSignal(prior, signal).catch(() => void 0);
      return captureAfter(afterMs, signal);
    }
    return waitForPromiseWithSignal(runSnapshot("after-boundary"), signal);
  }
  function getFreshSnapshot() {
    const requestSequence = ++sequence;
    if (freshQueued?.startSequence === null) {
      return freshQueued.promise.then(snapshotValue);
    }
    const priorFresh = freshQueued?.promise ?? null;
    const priorScan = inFlight3;
    const entry = {
      promise: Promise.resolve(void 0),
      startSequence: null
    };
    entry.promise = Promise.resolve().then(async () => {
      for (const prior of [priorFresh, priorScan]) {
        if (!prior) {
          continue;
        }
        try {
          await prior;
        } catch {
        }
      }
      entry.startSequence = ++sequence;
      if (entry.startSequence <= requestSequence) {
        throw new Error("fresh process snapshot did not start after request");
      }
      return runSnapshot("fresh");
    });
    freshQueued = entry;
    const clearQueued = () => {
      if (freshQueued === entry) {
        freshQueued = null;
      }
    };
    void entry.promise.then(clearQueued, clearQueued);
    return entry.promise.then(snapshotValue);
  }
  function peekSnapshot() {
    if (cached2 && deps.now() - cached2.completedAtMs < ttlMs) {
      return Promise.resolve(cached2.value);
    }
    return (inFlight3 ?? freshQueued?.promise)?.then(snapshotValue) ?? null;
  }
  return {
    getSnapshot,
    getSnapshotWithAge,
    getFreshSnapshot,
    peekSnapshot,
    reset: () => {
      clearTimeout(expiryTimer ?? void 0);
      expiryTimer = null;
      cached2 = null;
      inFlight3 = null;
      sequence = 0;
      freshQueued = null;
    }
  };
}
function readProcessSnapshot(reader, fresh, afterMs, signal) {
  if (afterMs === void 0) {
    return fresh ? reader.getFreshSnapshot() : reader.getSnapshot();
  }
  const budget = AbortSignal.timeout(1200);
  return reader.getSnapshotWithAge(afterMs, signal ? AbortSignal.any([budget, signal]) : budget).then(({ value }) => value);
}

// src/main/windows/windows-command-line-recovery-health.ts
var warned = false;
function reportWindowsCommandLineRecoveryHealth(rows) {
  if (warned) {
    return;
  }
  const self = rows.find((row) => row.pid === process.pid);
  if (!self || (self.commandLine ?? "") !== "") {
    return;
  }
  warned = true;
  const recovered = rows.filter((row) => (row.commandLine ?? "") !== "").length;
  console.warn(
    "[windows-process-table] command-line recovery is refused on this host: the querying process has no command line of its own, so NtQueryInformationProcess(ProcessCommandLineInformation) is failing for every process. Agent identity matching falls back to image names. A hooked ntdll that does not know class 60 is the usual cause.",
    { processes: rows.length, withCommandLine: recovered }
  );
}

// src/main/windows/windows-process-table-cim-scan.ts
var import_process_host15 = __toESM(require_run_process());
var import_windows_system_binary8 = __toESM(require_windows_system_binary());
var WINDOWS_CIM_QUERY_TIMEOUT_MS = 3e3;
var WINDOWS_CIM_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
var WITHHELD_COMMAND_LINE_IMAGE = "lsass.exe";
var POWERSHELL_PROCESS_QUERY = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; & { Get-CimInstance -ClassName Win32_Process -Property CommandLine,Name,ParentProcessId,ProcessId -Filter "Name <> '${WITHHELD_COMMAND_LINE_IMAGE}'"; Get-CimInstance -ClassName Win32_Process -Property Name,ParentProcessId,ProcessId -Filter "Name = '${WITHHELD_COMMAND_LINE_IMAGE}'" } | Select-Object CommandLine,Name,ParentProcessId,ProcessId | ConvertTo-Json -Compress`;
function fieldAsString(value) {
  if (typeof value === "string") {
    return value;
  }
  return value === null || value === void 0 ? "" : String(value);
}
function fieldAsNumber(value) {
  if (typeof value === "number") {
    return value;
  }
  return typeof value === "string" ? Number.parseInt(value, 10) : Number.NaN;
}
function parseWindowsCimProcessRows(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return [];
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  const items = Array.isArray(parsed) ? parsed : [parsed];
  return items.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const row = item;
    const pid = fieldAsNumber(row.ProcessId);
    const ppid = fieldAsNumber(row.ParentProcessId);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid)) {
      return [];
    }
    const name = fieldAsString(row.Name);
    const commandLine = fieldAsString(row.CommandLine);
    return [
      {
        pid,
        ppid,
        name,
        command: commandLine || name,
        ...commandLine.trim().length === 0 ? { commandLineUnavailable: true } : {}
      }
    ];
  });
}
async function readWindowsProcessRowsWithCim() {
  const result = await (0, import_process_host15.runProcess)({
    program: (0, import_windows_system_binary8.windowsPowerShellPath)(),
    args: ["-NoProfile", "-NonInteractive", "-Command", POWERSHELL_PROCESS_QUERY],
    timeoutMs: WINDOWS_CIM_QUERY_TIMEOUT_MS,
    maxOutputBytes: WINDOWS_CIM_MAX_OUTPUT_BYTES
  });
  if (result.timedOut || result.code !== 0) {
    throw new Error(
      `windows process table CIM scan failed (code=${result.code} timedOut=${result.timedOut})`
    );
  }
  const rows = parseWindowsCimProcessRows(result.stdout);
  if (!rows || rows.length === 0) {
    throw new Error("windows process table CIM scan returned no rows");
  }
  return rows;
}

// src/main/windows/windows-process-table-timeout-error.ts
var WindowsProcessTableTimeoutError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "WindowsProcessTableTimeoutError";
  }
};

// src/main/windows/windows-process-identity-rows.ts
function toIdentityRow(row) {
  return {
    pid: row.pid,
    ppid: row.ppid,
    name: row.name,
    ...typeof row.creationTimeMs === "number" ? { creationTimeMs: row.creationTimeMs } : {}
  };
}
var identityProjections = /* @__PURE__ */ new WeakMap();
function projectIdentityRows(rows) {
  let identity = identityProjections.get(rows);
  if (!identity) {
    identity = rows.map(toIdentityRow);
    identityProjections.set(rows, identity);
  }
  return identity;
}

// src/main/windows/windows-process-table.ts
var requireFromMain2 = installSiblingRequire(__filename);
var requireNative = requireFromMain2;
var PROCESS_DATA_FLAG = { None: 0, Memory: 1, CommandLine: 2, CreationTime: 4 };
var RELAY_ADDON_FILENAME = `./${ORCAD_WINDOWS_PROCESS_TREE_FILENAME}`;
var FLAGGED_ADDON_IMPORT = "ReadProcessMemory";
function stagedRelayAddonIsUnpatched() {
  const addonPath = requireNative.resolve?.(RELAY_ADDON_FILENAME);
  if (!addonPath) {
    return false;
  }
  try {
    return (0, import_node_fs5.readFileSync)(addonPath).includes(FLAGGED_ADDON_IMPORT);
  } catch {
    return false;
  }
}
var warnedAboutCimFallback = false;
var cachedModule;
var moduleLoader = loadWindowsProcessTree;
var cimScan = readWindowsProcessRowsWithCim;
function adaptAddon(addon) {
  return {
    // The addon's other exports (its job functions) stay reachable through the adapter.
    ...addon,
    ProcessDataFlag: PROCESS_DATA_FLAG,
    supportedProcessDataFlags: addon.supportedProcessDataFlags,
    getProcessCreationTime: addon.getProcessCreationTime,
    getAllProcesses: (callback, flags) => addon.getProcessList(callback, flags ?? 0)
  };
}
function loadWindowsProcessTree() {
  if (cachedModule !== void 0) {
    return cachedModule;
  }
  if (process.platform !== "win32") {
    cachedModule = null;
    return cachedModule;
  }
  try {
    cachedModule = requireNative("@vscode/windows-process-tree");
    return cachedModule;
  } catch {
  }
  try {
    const addon = requireNative(RELAY_ADDON_FILENAME);
    if (typeof addon?.getProcessList !== "function") {
      cachedModule = null;
      return cachedModule;
    }
    if (stagedRelayAddonIsUnpatched()) {
      console.warn(
        `[windows-process-table] the addon staged beside the relay bundle still imports ${FLAGGED_ADDON_IMPORT}, so it was built from unpatched source and reads every process address space. Refusing it and falling back to the CIM scan; redeploy the relay so the staged addon is rebuilt.`
      );
      cachedModule = null;
      return cachedModule;
    }
    cachedModule = adaptAddon(addon);
  } catch {
    cachedModule = null;
  }
  return cachedModule;
}
var WINDOWS_PROCESS_QUERY_TIMEOUT_MS = 3e3;
var unreturnedReads = /* @__PURE__ */ new Set();
var readSequence = 0;
var nativeReaderEpoch = 0;
var nativeReadGate = Promise.resolve();
var IDENTITY_PROJECTION = {
  flags: (native) => native.ProcessDataFlag.None | (native.ProcessDataFlag.CreationTime ?? 0),
  fromNative: toIdentityRow
};
var DETAILED_PROJECTION = {
  flags: (native) => IDENTITY_PROJECTION.flags(native) | native.ProcessDataFlag.CommandLine,
  fromNative: (row) => ({ ...toIdentityRow(row), command: row.commandLine ?? "" }),
  cimFallback: readCimRows
};
function ignoreSettlement() {
}
function readNativeRows(projection) {
  const attempt = nativeReadGate.then(() => readOneSnapshot(projection));
  nativeReadGate = attempt.then(ignoreSettlement, ignoreSettlement);
  return attempt;
}
function readOneSnapshot(projection) {
  const native = moduleLoader();
  if (!native) {
    if (process.platform === "win32" && projection.cimFallback) {
      if (!warnedAboutCimFallback) {
        warnedAboutCimFallback = true;
        console.warn(
          "[windows-process-table] no native binding; falling back to a powershell.exe CIM scan at each caller poll. See docs/reference/windows-process-enumeration.md."
        );
      }
      return projection.cimFallback();
    }
    return Promise.reject(new Error("windows process table unavailable"));
  }
  if (unreturnedReads.size > 0) {
    return Promise.reject(
      new WindowsProcessTableTimeoutError(
        "windows process table is wedged: an earlier read has not returned"
      )
    );
  }
  const readId = ++readSequence;
  const readerEpoch = nativeReaderEpoch;
  const flags = projection.flags(native);
  return new Promise((resolve8, reject) => {
    let deadline;
    try {
      deadline = setTimeout(() => {
        if (readerEpoch === nativeReaderEpoch) {
          unreturnedReads.add(readId);
        }
        reject(new WindowsProcessTableTimeoutError("windows process table timed out"));
      }, WINDOWS_PROCESS_QUERY_TIMEOUT_MS);
      deadline.unref?.();
      native.getAllProcesses((processes) => {
        clearTimeout(deadline);
        unreturnedReads.delete(readId);
        if (!Array.isArray(processes)) {
          reject(new Error("windows process table returned no snapshot"));
          return;
        }
        if (!processes.some((row) => row.pid === process.pid)) {
          reject(new Error("windows process table is unreadable"));
          return;
        }
        if ((flags & native.ProcessDataFlag.CommandLine) !== 0) {
          reportWindowsCommandLineRecoveryHealth(processes);
        }
        resolve8(processes.map(projection.fromNative));
      }, flags);
    } catch (error) {
      clearTimeout(deadline);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
async function readCimRows() {
  const rows = await cimScan();
  if (!rows.some((row) => row.pid === process.pid)) {
    throw new Error("windows process table is unreadable");
  }
  return rows;
}
var identityReader = createProcessTableSnapshotReader({
  runPs: () => readNativeRows(IDENTITY_PROJECTION),
  now: () => Date.now()
});
var detailedReader = createProcessTableSnapshotReader({
  runPs: () => readNativeRows(DETAILED_PROJECTION),
  now: () => Date.now()
});
async function readIdentityRows(fresh, afterMs, signal) {
  const detailed = moduleLoader() === null ? readProcessSnapshot(detailedReader, fresh, afterMs, signal) : fresh ? null : detailedReader.peekSnapshot();
  return detailed ? projectIdentityRows(await detailed) : readProcessSnapshot(identityReader, fresh, afterMs, signal);
}
var readWindowsProcessTable = detailedReader.getSnapshot;
var readWindowsProcessTableFresh = detailedReader.getFreshSnapshot;
function readWindowsProcessIdentityTableFresh(afterMs, signal) {
  return readIdentityRows(true, afterMs, signal);
}
function isWindowsProcessStartTimeAvailable({
  requireCompleteWalk = false
} = {}) {
  const native = moduleLoader();
  return native !== null && ((native.supportedProcessDataFlags ?? 0) & PROCESS_DATA_FLAG.CreationTime) !== 0 && // A complete walk lets a missing PID prove absence. getProcessList rejects truncated walks
  // since #54295, and this export landed later (#61659), so it marks such a binary.
  (!requireCompleteWalk || typeof native.getSnapshotProcessCreationTime === "function");
}
function readWindowsProcessCreationTime(pid) {
  if (process.platform !== "win32" || !Number.isSafeInteger(pid) || pid <= 0 || pid > 4294967295) {
    return null;
  }
  try {
    const value = moduleLoader()?.getProcessCreationTime?.(pid);
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

// src/shared/crash-reporting/crash-report-redaction.ts
var MAX_STRING_DETAIL_LENGTH = 240;
var MAX_STACK_DETAIL_LENGTH = 4e3;
var MAX_BREADCRUMB_NAME_LENGTH = 80;
var MAX_BREADCRUMBS = 30;
var SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[baprse]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/gi
];
var PRIVATE_KEY_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]*?(?:-----END PGP PRIVATE KEY BLOCK-----|$)/g
];
var CREDENTIAL_URL_PATTERN = /\b[A-Za-z0-9._%+-]+:[A-Za-z0-9._%+-]+@(?=[^/\s]+)/g;
var SECRET_KEY = String.raw`(?:[A-Za-z0-9_]+_)?(?:token|access[_-]?token|refresh[_-]?token|api[_-]?key|client[_-]?secret|secret|password|account[_-]?key|access[_-]?key|private[_-]?key)`;
var SECRET_KEY_END = String.raw`(?:\\?["'])?\s*[:=]`;
var NEXT_SECRET = String.raw`[\s,;&{]{0,8}\\?["']?\b${SECRET_KEY}${SECRET_KEY_END}`;
var BEFORE_NEXT_SECRET = String.raw`(?!${NEXT_SECRET})`;
var BEFORE_NEXT_QUOTED_SECRET = String.raw`(?!${NEXT_SECRET}[ \t]*")`;
var QUOTED_VALUE_END = String.raw`(?=\r|\n|$)`;
var SECRET_ASSIGNMENT_PATTERN = new RegExp(
  String.raw`\b(${SECRET_KEY})${SECRET_KEY_END}\s*(?:\\"(?:${BEFORE_NEXT_SECRET}(?:\\[^"\r\n]|[^"\\\r\n]))*(?:\\"|\\?${QUOTED_VALUE_END}|(?=${NEXT_SECRET}))|"(?:${BEFORE_NEXT_QUOTED_SECRET}(?:\\.|[^"\\\r\n]))*"|"(?:${BEFORE_NEXT_SECRET}(?:\\.|[^"\\\r\n]))*(?:\\?${QUOTED_VALUE_END}|(?=${NEXT_SECRET}))|'[^'\r\n]*(?:'|${QUOTED_VALUE_END})|(?:Bearer[ \t]+)?[^&\s,;]+)`,
  "gi"
);
var PATH_PATTERNS = [
  // Redact file:// URLs before generic path rules; quoted first so spaces stay intact.
  /(["'`])file:\/\/(?:(?!\1)[^<>\n\r])+\1/gi,
  /\bfile:\/\/[^\s"'`<>)]+/gi,
  new RegExp(QUOTED_FORWARD_SLASH_WSL_PATH_SOURCE, "gi"),
  new RegExp(UNQUOTED_FORWARD_SLASH_WSL_PATH_SOURCE, "gi"),
  /(["'`])\/[A-Za-z0-9._-]+\/(?:(?!\1)[^<>\n\r])+\1/g,
  /(["'`])[A-Za-z]:\\(?:(?!\1)[^<>\n\r])+\1/gi,
  /(["'`])\\\\[^\\\s"'`<>\n\r)]+\\(?:(?!\1)[^<>\n\r])+\1/gi,
  /(?<![A-Za-z0-9./])\/[A-Za-z0-9._-]+\/(?:\\ |[^\s"'`<>)]*)/g,
  /(?<![A-Za-z0-9])[A-Za-z]:\\(?:\\ |[^\s"'`<>\n\r)]*)/gi,
  /\\\\[^\\\s"'`<>\n\r)]+\\(?:\\ |[^\s"'`<>\n\r)]*)/gi,
  /%(?:USERPROFILE|APPDATA|LOCALAPPDATA|HOMEDRIVE|HOMEPATH)%[^\s"'`<>)]*/gi
];
function redactSecretLike(value) {
  let redacted = value;
  for (const pattern of PRIVATE_KEY_PATTERNS) {
    redacted = redacted.replace(pattern, "[redacted-secret]");
  }
  redacted = redacted.replace(CREDENTIAL_URL_PATTERN, "[redacted-credential]@");
  redacted = redacted.replace(
    SECRET_ASSIGNMENT_PATTERN,
    (_match, key2) => `${key2}=[redacted]`
  );
  for (const pattern of SECRET_PATTERNS) {
    redacted = redacted.replace(pattern, "[redacted-secret]");
  }
  return redacted;
}
function sanitizeCrashReportString(value, maxLength = MAX_STRING_DETAIL_LENGTH) {
  let sanitized = value;
  for (const pattern of PRIVATE_KEY_PATTERNS) {
    sanitized = sanitized.replace(pattern, "[redacted-secret]");
  }
  for (const pattern of PATH_PATTERNS) {
    sanitized = sanitized.replace(pattern, "[redacted-path]");
  }
  sanitized = redactSecretLike(sanitized);
  return sanitized.length > maxLength ? `${sliceAtCodeUnitLimit(sanitized, maxLength)}...` : sanitized;
}
function sanitizeCrashReportDetails(details) {
  const sanitized = {};
  for (const [key2, value] of Object.entries(details)) {
    if (typeof value === "string") {
      const normalizedKey = key2.replace(/([a-z0-9])([A-Z])/g, "$1_$2");
      if (/(?:^|_)path$/i.test(normalizedKey)) {
        sanitized[key2] = "[redacted-path]";
      } else {
        const maxLength = /(?:^|_)(?:stack|component_stack|error_stack|minidump_check_message)$/i.test(
          normalizedKey
        ) ? MAX_STACK_DETAIL_LENGTH : MAX_STRING_DETAIL_LENGTH;
        sanitized[key2] = sanitizeCrashReportString(value, maxLength);
      }
    } else if (typeof value === "number" && Number.isFinite(value)) {
      sanitized[key2] = value;
    } else if (typeof value === "boolean" || value === null) {
      sanitized[key2] = value;
    }
  }
  return sanitized;
}
function sanitizeCrashReportBreadcrumbs(breadcrumbs2) {
  if (!breadcrumbs2 || breadcrumbs2.length === 0) {
    return void 0;
  }
  const sanitized = breadcrumbs2.slice(-MAX_BREADCRUMBS).map((breadcrumb) => {
    if (!breadcrumb.name.trim() || !breadcrumb.createdAt.trim()) {
      return null;
    }
    const data = breadcrumb.data ? sanitizeCrashReportDetails(breadcrumb.data) : {};
    const origin = breadcrumb.origin ? sliceAtCodeUnitLimit(sanitizeCrashReportString(breadcrumb.origin), 80) : "";
    return {
      createdAt: sanitizeCrashReportString(breadcrumb.createdAt),
      name: sliceAtCodeUnitLimit(
        sanitizeCrashReportString(breadcrumb.name),
        MAX_BREADCRUMB_NAME_LENGTH
      ),
      ...Object.keys(data).length > 0 ? { data } : {},
      ...origin ? { origin } : {}
    };
  }).filter((breadcrumb) => breadcrumb !== null);
  return sanitized.length > 0 ? sanitized : void 0;
}

// src/main/crash-reporting/breadcrumbs/crash-breadcrumb-store.ts
var MAX_BREADCRUMBS2 = 30;
var MAX_RETAINED_BREADCRUMBS = 10;
var MAX_COALESCE_KEYS = 128;
var monotonicNow = () => performance.now();
var breadcrumbs = [];
var retainedBreadcrumbs = /* @__PURE__ */ new Map();
var coalescedBreadcrumbs = /* @__PURE__ */ new Map();
function retainedBreadcrumbKey(breadcrumb) {
  if (breadcrumb.name !== "renderer_memory_highwater") {
    return null;
  }
  const surface = breadcrumb.data?.rendererSurface;
  const threshold = breadcrumb.data?.thresholdPct !== void 0 ? `pct${String(breadcrumb.data.thresholdPct)}` : `privMB${String(breadcrumb.data?.thresholdPrivateMB)}`;
  return `${breadcrumb.name}:${String(surface)}:${threshold}:${breadcrumb.origin ?? "global"}`;
}
function recordCrashBreadcrumb(name, data, origin) {
  const sanitized = sanitizeCrashReportBreadcrumbs([
    {
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      name,
      data,
      ...origin ? { origin } : {}
    }
  ]);
  const breadcrumb = sanitized?.[0];
  if (!breadcrumb) {
    return;
  }
  const retainedKey = retainedBreadcrumbKey(breadcrumb);
  if (retainedKey) {
    retainedBreadcrumbs.delete(retainedKey);
    retainedBreadcrumbs.set(retainedKey, breadcrumb);
    while (retainedBreadcrumbs.size > MAX_RETAINED_BREADCRUMBS) {
      const oldestKey = retainedBreadcrumbs.keys().next();
      if (oldestKey.done) {
        break;
      }
      retainedBreadcrumbs.delete(oldestKey.value);
    }
    return breadcrumb;
  }
  breadcrumbs.push(breadcrumb);
  if (breadcrumbs.length > MAX_BREADCRUMBS2) {
    breadcrumbs.splice(evictionIndex(breadcrumbs), 1);
  }
  return breadcrumb;
}
function evictionGroupKey(entry) {
  return `${entry.name}\0${entry.origin ?? ""}`;
}
function ownsUnresolvedRepeats(entry) {
  for (const state of coalescedBreadcrumbs.values()) {
    if (state.emitted === entry && state.suppressed > state.resolved) {
      return true;
    }
  }
  return false;
}
function evictionIndex(ring) {
  const counts = /* @__PURE__ */ new Map();
  for (const entry of ring) {
    const key2 = evictionGroupKey(entry);
    counts.set(key2, (counts.get(key2) ?? 0) + 1);
  }
  let crowdedKey = "";
  let crowdedCount = 0;
  for (const entry of ring) {
    const key2 = evictionGroupKey(entry);
    const count = counts.get(key2) ?? 0;
    if (count > crowdedCount) {
      crowdedKey = key2;
      crowdedCount = count;
    }
  }
  let oldestOfGroup = 0;
  let foundGroup = false;
  for (let index = 0; index < ring.length - 1; index += 1) {
    if (evictionGroupKey(ring[index]) !== crowdedKey) {
      continue;
    }
    if (!foundGroup) {
      oldestOfGroup = index;
      foundGroup = true;
    }
    if (!ownsUnresolvedRepeats(ring[index])) {
      return index;
    }
  }
  return oldestOfGroup;
}
function recordCoalescedCrashBreadcrumb({
  name,
  data,
  coalesceKey,
  minIntervalMs,
  origin
}) {
  const now = monotonicNow();
  const previous = coalescedBreadcrumbs.get(coalesceKey);
  if (previous && now - previous.windowStartedAtMs < minIntervalMs) {
    previous.suppressed += 1;
    previous.pending = data;
    coalescedBreadcrumbs.delete(coalesceKey);
    coalescedBreadcrumbs.set(coalesceKey, previous);
    return void 0;
  }
  for (const [key2, entry] of coalescedBreadcrumbs) {
    if (now - entry.windowStartedAtMs >= minIntervalMs) {
      if (key2 !== coalesceKey) {
        preservePendingCoalescedBreadcrumb(entry);
      }
      coalescedBreadcrumbs.delete(key2);
    }
  }
  coalescedBreadcrumbs.delete(coalesceKey);
  const suppressedSinceLast = previous ? previous.suppressed - previous.resolved : 0;
  const state = {
    name,
    windowStartedAtMs: now,
    suppressed: 0,
    carried: suppressedSinceLast,
    resolved: 0,
    ...origin ? { origin } : {}
  };
  coalescedBreadcrumbs.set(coalesceKey, state);
  while (coalescedBreadcrumbs.size > MAX_COALESCE_KEYS) {
    const oldest = coalescedBreadcrumbs.entries().next();
    if (oldest.done) {
      break;
    }
    preservePendingCoalescedBreadcrumb(oldest.value[1]);
    coalescedBreadcrumbs.delete(oldest.value[0]);
  }
  state.emitted = recordCrashBreadcrumb(
    name,
    suppressedSinceLast > 0 ? { ...data, suppressedSinceLast } : data,
    origin
  );
  return { suppressedSinceLast };
}
function isCoalescedCrumbStillInEvidence(crumb, reporterOrigin) {
  const retained = [...retainedBreadcrumbs.values()].filter(
    (breadcrumb) => isVisibleToReporter(breadcrumb, reporterOrigin)
  );
  if (retained.some((retainedBreadcrumb) => retainedBreadcrumb === crumb)) {
    return true;
  }
  const visibleRecent = breadcrumbs.filter(
    (breadcrumb) => isVisibleToReporter(breadcrumb, reporterOrigin)
  );
  return visibleReportWindow(visibleRecent, MAX_BREADCRUMBS2 - retained.length).some(
    (recentBreadcrumb) => recentBreadcrumb === crumb
  );
}
function visibleReportWindow(visibleRecent, budget) {
  if (visibleRecent.length <= budget) {
    return visibleRecent;
  }
  const window = [...visibleRecent];
  while (window.length > budget) {
    window.splice(evictionIndex(window), 1);
  }
  return window;
}
function resolvePendingCoalescedBreadcrumb(state, reporterOrigin) {
  if (!state.emitted || state.suppressed <= state.resolved) {
    return;
  }
  if (!isCoalescedCrumbStillInEvidence(state.emitted, reporterOrigin)) {
    state.emitted = void 0;
    return;
  }
  state.emitted.data = sanitizeCrashReportDetails({
    ...state.pending,
    suppressedSinceLast: state.carried + state.suppressed
  });
  state.resolved = state.suppressed;
  state.pending = void 0;
}
function preservePendingCoalescedBreadcrumb(state) {
  resolvePendingCoalescedBreadcrumb(state, state.origin);
  const unresolved = state.suppressed - state.resolved;
  if (state.emitted || unresolved <= 0) {
    return;
  }
  recordCrashBreadcrumb(
    state.name,
    { ...state.pending, suppressedSinceLast: unresolved },
    state.origin
  );
  state.resolved = state.suppressed;
  state.pending = void 0;
}
function isVisibleToReporter(breadcrumb, reporterOrigin) {
  return !reporterOrigin || !breadcrumb.origin || breadcrumb.origin === reporterOrigin;
}

// src/main/crash-reporting/process-exits/main-process-lifecycle-identity.ts
var import_node_crypto3 = require("node:crypto");
var mainProcessLifecycleIdentity = Object.freeze({
  mainProcessPid: process.pid,
  mainProcessLaunchId: (0, import_node_crypto3.randomUUID)(),
  mainProcessStartedAt: new Date(Date.now() - process.uptime() * 1e3).toISOString()
});
function getMainProcessLifecycleIdentity() {
  return mainProcessLifecycleIdentity;
}

// src/main/crash-reporting/breadcrumbs/durable-crash-breadcrumb.ts
function buildLifecycleData(data) {
  return {
    ...data ? sanitizeCrashReportDetails(data) : {},
    ...getMainProcessLifecycleIdentity()
  };
}
function traceDurableBreadcrumb(name, data, failureCause, flushMode = "async") {
  const span = startSpan("crash.breadcrumb", {
    attributes: {
      kind: "crash-breadcrumb",
      "breadcrumb.name": name,
      "breadcrumb.data": data
    }
  });
  if (failureCause) {
    span.fail(sanitizeCrashReportString(failureCause, 1e3));
  } else {
    span.end();
  }
  if (flushMode === "async") {
    drainActiveSinkAsync();
  } else {
    flushActiveSink();
  }
}
function recordCoalescedDurableCrashBreadcrumb({
  name,
  data,
  coalesceKey,
  minIntervalMs,
  origin,
  flushMode = "async"
}) {
  const sanitizedName = sanitizeCrashReportString(name);
  const lifecycleData = buildLifecycleData(data);
  const coalesced = recordCoalescedCrashBreadcrumb({
    name: sanitizedName,
    data: lifecycleData,
    coalesceKey,
    minIntervalMs,
    ...origin ? { origin } : {}
  });
  if (!coalesced) {
    return;
  }
  traceDurableBreadcrumb(
    sanitizedName,
    coalesced.suppressedSinceLast > 0 ? { ...lifecycleData, suppressedSinceLast: coalesced.suppressedSinceLast } : lifecycleData,
    void 0,
    flushMode
  );
}

// src/main/crash-reporting/process-exits/self-initiated-tree-kill-log.ts
var MAX_TRACKED_SELF_KILLS = 32;
var SELF_TREE_KILL_LOOKBACK_MS = 5e3;
var GROUP_KILL_COALESCE_MS = 6e4;
var selfInitiatedKills = [];
function isPidAddressedTreeKill(scope) {
  return scope === "win-taskkill-tree";
}
function evictOneSelfInitiatedTreeKill() {
  const lastCandidate = selfInitiatedKills.length - 1;
  const oldestGroupKill = selfInitiatedKills.findIndex(
    (kill, index) => index < lastCandidate && !isPidAddressedTreeKill(kill.scope)
  );
  selfInitiatedKills.splice(Math.max(oldestGroupKill, 0), 1);
}
function recordSelfInitiatedTreeKill({
  pid,
  site,
  scope,
  at = Date.now()
}) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }
  selfInitiatedKills.push({ pid, site, scope, at });
  while (selfInitiatedKills.length > MAX_TRACKED_SELF_KILLS) {
    evictOneSelfInitiatedTreeKill();
  }
  recordCoalescedDurableCrashBreadcrumb({
    name: "self_tree_kill",
    data: { pid, site, scope },
    coalesceKey: `${scope}\0${site}`,
    minIntervalMs: isPidAddressedTreeKill(scope) ? SELF_TREE_KILL_LOOKBACK_MS : GROUP_KILL_COALESCE_MS
  });
}
function recordRefusedOwnChromiumTreeKill(target) {
  recordCoalescedDurableCrashBreadcrumb({
    name: "self_tree_kill_refused_own_chromium",
    data: target,
    coalesceKey: `${target.site}\0${target.pid}`,
    minIntervalMs: SELF_TREE_KILL_LOOKBACK_MS
  });
}

// src/main/pty/process-retirement/orca-chromium-process-pids.ts
function isElectronBrowserMain() {
  return process.type === "browser";
}
function readOrcaChromiumProcessPids() {
  if (!hasAppEnvironment()) {
    return isElectronBrowserMain() ? null : /* @__PURE__ */ new Set();
  }
  try {
    const metrics = getAppEnvironment().getAppMetrics();
    if (!Array.isArray(metrics)) {
      recordUnreadableOwnChromiumMetrics(new Error("getAppMetrics returned a non-array"));
      return null;
    }
    const pids = metrics.map((metric) => metric.pid).filter((pid) => Number.isInteger(pid) && pid > 0);
    if (isElectronBrowserMain() && pids.length === 0) {
      recordUnreadableOwnChromiumMetrics(
        new Error("getAppMetrics returned no Electron process PIDs")
      );
      return null;
    }
    return new Set(pids);
  } catch (error) {
    recordUnreadableOwnChromiumMetrics(error);
    return null;
  }
}
var UNREADABLE_METRICS_COALESCE_MS = 6e4;
function recordUnreadableOwnChromiumMetrics(error) {
  try {
    recordCoalescedDurableCrashBreadcrumb({
      name: "own_chromium_pids_unreadable",
      data: { cause: errorMessage(error) },
      coalesceKey: "own-chromium-pids-unreadable",
      minIntervalMs: UNREADABLE_METRICS_COALESCE_MS
    });
  } catch {
  }
}

// src/main/pty/process-retirement/own-chromium-tree-kill-guard.ts
var import_process_tree_kill_gate = __toESM(require_process_tree_kill_gate());
function admitSelfInitiatedTreeKill(target) {
  let refused = false;
  if (target.scope === "win-taskkill-tree") {
    const ownChromiumPids = readOrcaChromiumProcessPids();
    refused = ownChromiumPids === null || target.pid === process.pid || ownChromiumPids.has(target.pid);
  }
  try {
    if (refused) {
      recordRefusedOwnChromiumTreeKill(target);
    } else {
      recordSelfInitiatedTreeKill(target);
    }
  } catch {
  }
  return !refused;
}

// src/main/worker-thread-child-process/worker-thread-child-process.ts
var import_wsl_not_installed_latch2 = __toESM(require_wsl_not_installed_latch());

// src/shared/concurrency/deadline-settle-notifier.ts
function monotonicNow2() {
  return performance.now();
}

// src/main/worker-thread-child-process/child-process-helper-transport.ts
var import_node_events = require("node:events");
var import_promises17 = require("node:fs/promises");
var import_fork_process = __toESM(require_fork_process());
var BOOT_DEADLINE_MS = 1e4;
var PING_INTERVAL_MS = 5e3;
var MISSED_PINGS_BEFORE_STALLED = 2;
var MISSED_PINGS_BEFORE_LAUNCH_KILL = 6;
var MISSED_PINGS_BEFORE_KILL = 7;
var DISCONNECT_GRACE_MS = 1e3;
function withExplicitEnv(request) {
  if (request.type !== "spawn") {
    return request;
  }
  const { env, gitEnvRecipe, ...spec } = request.spec;
  return {
    ...request,
    spec: {
      ...spec,
      env: env ? { ...env } : gitEnvRecipe ? applyGitEnvRecipe(gitEnvRecipe) : { ...process.env }
    }
  };
}
function helperEnv() {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  if (process.versions.electron) {
    env.ELECTRON_RUN_AS_NODE = "1";
  }
  return env;
}
function unrefHandle(handle) {
  if (handle && "unref" in handle && typeof handle.unref === "function") {
    handle.unref();
  }
}
async function killLaunchBeforeExec(helperPid) {
  const [children, helperCommand] = await Promise.all([
    (0, import_promises17.readFile)(`/proc/${helperPid}/task/${helperPid}/children`, "utf8"),
    (0, import_promises17.readFile)(`/proc/${helperPid}/cmdline`, "utf8")
  ]);
  for (const pid of children.split(" ").filter(Boolean)) {
    const command = await (0, import_promises17.readFile)(`/proc/${pid}/cmdline`, "utf8").catch(() => null);
    if (command === helperCommand) {
      process.kill(Number(pid), "SIGKILL");
    }
  }
}
var ChildProcessHelperTransport = class extends import_node_events.EventEmitter {
  helper;
  exited = Promise.withResolvers();
  answered = false;
  exitCode = null;
  disconnected = false;
  ended = false;
  unconfirmedLaunches = /* @__PURE__ */ new Set();
  pingTimer = null;
  missedPings = 0;
  blocked = false;
  constructor(entryPath, onLost) {
    super();
    const helper = (0, import_fork_process.forkProcess)({
      modulePath: entryPath,
      args: [],
      execArgv: "bun" in process.versions ? [] : ["--max-semi-space-size=1"],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      env: helperEnv()
    });
    this.helper = helper;
    const bootTimer = setTimeout(() => helper.kill("SIGKILL"), BOOT_DEADLINE_MS);
    bootTimer.unref();
    const end = (code) => {
      if (this.ended) {
        return;
      }
      this.ended = true;
      clearTimeout(bootTimer);
      this.stopPinging();
      if (!this.blocked) {
        onLost(this.answered);
      }
      this.exited.resolve(code);
      this.emit("exit", code);
    };
    const endOnceDrained = () => {
      if (this.exitCode !== null && this.disconnected) {
        end(this.exitCode);
      }
    };
    helper.on("message", (event) => {
      this.answered = true;
      clearTimeout(bootTimer);
      this.missedPings = 0;
      if (event === "helper-pong") {
        return;
      }
      if ("id" in event) {
        this.unconfirmedLaunches.delete(event.id);
        if (this.unconfirmedLaunches.size === 0) {
          this.stopPinging();
        }
      }
      this.emit("message", event);
    });
    helper.on("error", (error) => {
      if (this.listenerCount("error") > 0) {
        this.emit("error", error);
      }
      if (helper.pid === void 0) {
        end(1);
      }
    });
    helper.once("disconnect", () => {
      this.disconnected = true;
      endOnceDrained();
    });
    helper.once("exit", (code) => {
      this.exitCode = code ?? 1;
      endOnceDrained();
      setTimeout(() => helper.connected && helper.disconnect(), DISCONNECT_GRACE_MS).unref();
    });
    helper.stderr?.on(
      "data",
      (chunk) => console.error("[child-process-helper]", String(chunk).trimEnd())
    );
  }
  /** True once a launch has blocked the helper (a dead network folder does); new launches need another one. */
  get stalled() {
    return this.blocked;
  }
  stopPinging() {
    if (this.pingTimer) {
      clearTimeout(this.pingTimer);
      this.pingTimer = null;
    }
  }
  // Only a launch can block the helper, so an idle one is never woken.
  pingWhileLaunching() {
    this.pingTimer ??= setTimeout(() => {
      this.pingTimer = null;
      if (this.missedPings >= MISSED_PINGS_BEFORE_KILL) {
        console.warn("[child-process-helper] still blocked by a launch; ending it");
        this.helper.kill("SIGKILL");
        return;
      }
      if (this.missedPings === MISSED_PINGS_BEFORE_LAUNCH_KILL && this.helper.pid !== void 0) {
        void killLaunchBeforeExec(this.helper.pid).catch(() => {
        });
      }
      if (this.missedPings >= MISSED_PINGS_BEFORE_STALLED && !this.blocked) {
        this.blocked = true;
        console.warn("[child-process-helper] blocked by a launch; new launches use another helper");
      }
      this.missedPings++;
      this.helper.send("helper-ping", () => {
      });
      this.pingWhileLaunching();
    }, PING_INTERVAL_MS);
    this.pingTimer.unref();
  }
  postMessage(request) {
    if (request.type === "spawn" || request.type === "spawn-provider-owner") {
      if (this.unconfirmedLaunches.size === 0) {
        this.missedPings = 0;
      }
      this.unconfirmedLaunches.add(request.id);
      this.pingWhileLaunching();
    }
    this.helper.send(withExplicitEnv(request), () => {
    });
  }
  unref() {
    this.helper.unref();
    unrefHandle(this.helper.channel);
    unrefHandle(this.helper.stderr);
  }
  terminate() {
    this.helper.kill("SIGKILL");
    return this.exited.promise;
  }
};

// src/main/worker-thread-child-process/child-process-worker-factory.ts
var import_node_worker_threads3 = require("node:worker_threads");
var CHILD_PROCESS_WORKER_ENTRY = "worker-thread-child-process-entry.js";
function createChildProcessWorker() {
  const workerPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    CHILD_PROCESS_WORKER_ENTRY
  );
  return spawnWorkerThread(workerPath, { name: "orca-child-process-spawner", env: import_node_worker_threads3.SHARE_ENV });
}

// src/main/worker-thread-child-process/child-process-helper.ts
var MAX_HELPER_LOSSES = 3;
var enabled = false;
var losses = 0;
function childProcessHelperActive() {
  return enabled && losses < MAX_HELPER_LOSSES;
}
function createChildProcessHost() {
  if (!childProcessHelperActive()) {
    return createChildProcessWorker();
  }
  const entryPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    CHILD_PROCESS_WORKER_ENTRY
  );
  return new ChildProcessHelperTransport(entryPath, (answered) => {
    losses = answered ? losses + 1 : MAX_HELPER_LOSSES;
    if (!childProcessHelperActive()) {
      console.warn("[child-process-helper] unavailable; launching from the worker thread instead");
    }
  });
}
function isHelper(transport) {
  return transport instanceof ChildProcessHelperTransport;
}
function replaceWhenStalled(create) {
  let current = null;
  let replacement = null;
  return () => {
    current ??= create();
    if (current.stalled) {
      replacement ??= create();
    }
    if (replacement && (!current.stalled || replacement.isReady())) {
      current = replacement;
      replacement = null;
    }
    return current;
  };
}

// src/main/worker-thread-child-process/worker-thread-child-stdin.ts
var import_node_events2 = require("node:events");
var SPAWN_FAILED_EXIT_CODE = -1;
function toWorkerChildError(payload) {
  const { message, ...fields } = payload;
  return Object.assign(new Error(message), fields);
}
function isWorkerChildStdinWriteError(error) {
  return typeof error === "object" && error !== null && "syscall" in error ? error.syscall === "write" : false;
}
var WorkerThreadChildStdin = class extends import_node_events2.EventEmitter {
  constructor(id, send) {
    super();
    this.id = id;
    this.send = send;
  }
  id;
  send;
  write(data) {
    this.send({ type: "stdin-write", id: this.id, data });
    return true;
  }
  end(data) {
    if (data !== void 0 && data.length > 0) {
      this.write(data);
    }
    this.send({ type: "stdin-end", id: this.id });
  }
};
var WorkerThreadChildProcess = class extends import_node_events2.EventEmitter {
  constructor(id, send) {
    super();
    this.id = id;
    this.send = send;
    this.stdin = new WorkerThreadChildStdin(id, send);
  }
  id;
  send;
  ownedGroupStopping = false;
  ownedGroupTerminated = false;
  ownedGroupStopUnverified = false;
  closed = false;
  pid = void 0;
  /** Windows creation time captured on the worker thread immediately after spawn while the child handle is open; null means capture failed despite native support. */
  creationTimeMs = void 0;
  exitCode = null;
  signalCode = null;
  stdin;
  stdout = new import_node_events2.EventEmitter();
  stderr = new import_node_events2.EventEmitter();
  kill(signal) {
    if (this.closed) {
      return false;
    }
    const exited = this.exitCode !== null || this.signalCode !== null;
    return this.send({ type: "kill", id: this.id, signal }) && !exited;
  }
  /** The reader is done with one stream, or both; later output stays on the worker instead of crossing to this thread. */
  discardOutput(stream) {
    if (!this.closed) {
      this.send({ type: "discard-output", id: this.id, ...stream ? { stream } : {} });
    }
  }
  /** Withdraws a launch the worker has not started yet; no effect once it has. */
  cancelPendingSpawn() {
    if (!this.closed && this.pid === void 0) {
      this.send({ type: "cancel-spawn", id: this.id });
    }
  }
  stopOwnedGroup() {
    this.ownedGroupStopping = true;
    return this.send({ type: "stop-owned-group", id: this.id });
  }
  receive(event) {
    switch (event.type) {
      case "group-terminated":
        this.ownedGroupTerminated = true;
        this.emit("group-terminated");
        return;
      case "group-stop-unverified":
        this.ownedGroupStopUnverified = true;
        this.emit("group-stop-unverified");
        return;
      case "spawn":
        this.pid = event.pid;
        this.creationTimeMs = event.creationTimeMs;
        this.emit("spawn");
        return;
      case "stdout":
      case "stderr":
        try {
          this[event.type].emit(
            "data",
            Buffer.from(event.chunk.buffer, event.chunk.byteOffset, event.chunk.byteLength)
          );
        } finally {
          this.send({ type: "output-consumed", id: this.id, bytes: event.chunk.byteLength });
        }
        return;
      case "error":
        if (isWorkerChildStdinWriteError(event.error) && this.stdin.listenerCount("error") > 0) {
          this.stdin.emit("error", toWorkerChildError(event.error));
          return;
        }
        this.emitErrorIfObserved(event.error);
        return;
      case "spawn-error":
        this.emit("group-terminated");
        this.emitErrorIfObserved(event.error);
        this.receive({ type: "exit", id: this.id, code: SPAWN_FAILED_EXIT_CODE, signal: null });
        this.receive({ type: "close", id: this.id, code: SPAWN_FAILED_EXIT_CODE, signal: null });
        return;
      case "exit":
        this.exitCode = event.code;
        this.signalCode = event.signal;
        this.emit("exit", event.code, event.signal);
        return;
      case "close":
        this.closed = true;
        this.emit("close", event.code, event.signal);
    }
  }
  // Ignore unobserved late errors after caller detach or EventEmitter would throw fatally into main.
  emitErrorIfObserved(payload) {
    if (this.listenerCount("error") > 0) {
      this.emit("error", toWorkerChildError(payload));
    }
  }
};

// src/main/worker-thread-child-process/worker-thread-child-process.ts
var IDLE_TEARDOWN_MS = 45e3;
var MAX_START_RETRY_DELAY_MS = 5 * 6e4;
var WORKER_CHILD_ABANDONED_CODE = "ERR_ORCA_WORKER_CHILD_ABANDONED";
function isAbandonedWorkerChildError(error) {
  return typeof error === "object" && error !== null && "code" in error ? error.code === WORKER_CHILD_ABANDONED_CODE : false;
}
var WorkerThreadChildProcessHost = class {
  host;
  children = /* @__PURE__ */ new Map();
  providerOwners = /* @__PURE__ */ new Map();
  // Detached provider owners whose uv_process_t lives on this worker; keep the worker alive until they exit so they are reaped.
  liveProviderOwners = /* @__PURE__ */ new Set();
  discoveries = /* @__PURE__ */ new Map();
  nextId = 1;
  workerAnswered = false;
  workerError = null;
  // Consecutive workers that died before answering; one may be transient, an unloadable chunk is not, so back off.
  startFailures = 0;
  retryStartAt = 0;
  // Settles true on the current worker's 'ready', false if it exits first.
  ready = null;
  constructor(factory = createChildProcessHost) {
    this.host = new LazyWorkerThreadHost({
      factory,
      idleTeardownMs: IDLE_TEARDOWN_MS,
      onMessage: (event) => this.route(event),
      // A worker error can arrive ahead of messages it already posted; its exit comes after them, so decide there.
      onError: (error) => {
        this.workerError ??= error.message;
      },
      onExit: (code) => this.abandonAll(
        this.workerError === null ? `Child process worker exited with code ${code}` : `Child process worker failed: ${this.workerError}`
      ),
      // Replacing a retired helper would fork this process at its current size.
      isIdle: () => this.idle() && (!isHelper(this.host.current) || this.stalled),
      onUnavailable: (error) => console.warn(`[worker-thread-child-process] worker unavailable. ${errorMessage(error)}`)
    });
  }
  /** A launch is blocking this host's helper; what it already runs stays with it. */
  get stalled() {
    return isHelper(this.host.current) && this.host.current.stalled;
  }
  /** Starts or reuses the worker; false while it cannot run. After a failed start, false until a replacement answers. */
  available() {
    return this.ensureWorker() && (this.startFailures === 0 || this.workerAnswered);
  }
  /** True once the worker has loaded its entry; false if it can't start or dies first. */
  whenReady() {
    return this.ensureWorker() && this.ready ? this.ready.promise : Promise.resolve(false);
  }
  /** Starts a cold worker without waiting; its first message is 'ready', so having answered means loaded. */
  isReady() {
    return this.ensureWorker() && this.workerAnswered;
  }
  ensureWorker() {
    if (!this.host.current) {
      if (monotonicNow2() < this.retryStartAt) {
        return false;
      }
      this.workerAnswered = false;
      this.workerError = null;
      this.ready?.settle(false);
      const ready = Promise.withResolvers();
      this.ready = { promise: ready.promise, settle: ready.resolve };
    }
    return this.host.ensure() !== null;
  }
  spawn(spec) {
    const id = this.nextId++;
    const child = new WorkerThreadChildProcess(id, (request) => this.post(request));
    if (this.ensureWorker()) {
      this.host.clearIdleTimer();
      this.children.set(id, child);
      if (this.post({ type: "spawn", id, spec })) {
        return child;
      }
      this.forget(id);
    }
    process.nextTick(
      () => child.receive({
        type: "spawn-error",
        id,
        error: {
          message: "Child process worker is unavailable",
          code: "ERR_ORCA_WORKER_UNAVAILABLE"
        }
      })
    );
    return child;
  }
  spawnProviderOwner(spec) {
    const id = this.nextId++;
    if (!this.ensureWorker()) {
      return Promise.reject(new Error("Child process worker is unavailable"));
    }
    this.host.clearIdleTimer();
    return new Promise((resolve8, reject) => {
      this.providerOwners.set(id, { resolve: resolve8, reject });
      const worker = this.host.current;
      try {
        if (!worker) {
          throw new Error("Child process worker is unavailable");
        }
        worker.postMessage({ type: "spawn-provider-owner", id, spec });
      } catch (error) {
        this.providerOwners.delete(id);
        this.scheduleIdleIfEmpty();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
  discover(query, signal) {
    const id = this.nextId++;
    return new Promise((resolve8, reject) => {
      if (workerDisabled() || signal?.aborted || !this.ensureWorker()) {
        throw new Error("Discovery worker unavailable");
      }
      this.host.clearIdleTimer();
      const finish = (result) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        this.discoveries.delete(id);
        this.scheduleIdleIfEmpty();
        if (result) {
          resolve8(result);
        } else {
          reject(new Error("Windows discovery failed"));
        }
      };
      const cancel = () => {
        this.post({ type: "cancel-discover", id });
        finish();
      };
      signal?.addEventListener("abort", cancel);
      const timer = setTimeout(cancel, 1e4);
      timer.unref?.();
      this.discoveries.set(id, finish);
      if (!this.post({ type: "discover", id, query, deadlineAt: Date.now() + 1e4 })) {
        finish();
      }
    });
  }
  idle() {
    const { children, discoveries, providerOwners, liveProviderOwners } = this;
    return !(children.size || discoveries.size || providerOwners.size || liveProviderOwners.size);
  }
  scheduleIdleIfEmpty() {
    if (this.idle()) {
      this.host.scheduleIdleTeardown();
    }
  }
  post(request) {
    const worker = this.host.current;
    const { id } = request;
    if (!worker || !this.discoveries.has(id) && !this.children.has(id)) {
      return false;
    }
    try {
      worker.postMessage(request);
      return true;
    } catch {
      return false;
    }
  }
  route(event) {
    this.workerAnswered = true;
    this.startFailures = 0;
    if (event.type === "discovered") {
      this.discoveries.get(event.id)?.(event.result);
      return;
    }
    if (event.type === "ready") {
      this.ready?.settle(true);
      this.scheduleIdleIfEmpty();
      return;
    }
    if (event.type === "provider-owner-exit") {
      this.liveProviderOwners.delete(event.id);
      this.scheduleIdleIfEmpty();
      return;
    }
    if (event.type === "provider-owner-spawned" || event.type === "provider-owner-error") {
      const pending4 = this.providerOwners.get(event.id);
      this.providerOwners.delete(event.id);
      if (event.type === "provider-owner-spawned") {
        this.liveProviderOwners.add(event.id);
      }
      this.scheduleIdleIfEmpty();
      if (pending4) {
        if (event.type === "provider-owner-spawned") {
          pending4.resolve({ pid: event.pid });
        } else {
          pending4.reject(toWorkerChildError(event.error));
        }
      }
      return;
    }
    const child = this.children.get(event.id);
    if (!child) {
      return;
    }
    child.receive(event);
    if (event.type === "close" && event.retained) {
      this.post({ type: "release", id: event.id });
    }
    if (event.type === "spawn-error" || child.closed && (!child.ownedGroupStopping || child.ownedGroupTerminated || child.ownedGroupStopUnverified)) {
      this.forget(event.id);
    }
  }
  forget(id) {
    this.children.delete(id);
    this.scheduleIdleIfEmpty();
  }
  // Worker death closes stdin for graceful stop but proves no child exit; omit close so drain windows/home locks still expire normally.
  abandonAll(message) {
    this.ready?.settle(false);
    if (!this.workerAnswered) {
      if (this.startFailures === 0) {
        console.warn(`[worker-thread-child-process] worker died before answering. ${message}`);
      }
      this.retryStartAt = monotonicNow2() + Math.min((2 ** this.startFailures - 1) * 1e3, MAX_START_RETRY_DELAY_MS);
      this.startFailures++;
    }
    this.workerAnswered = false;
    this.workerError = null;
    const abandoned = [...this.children.values()];
    this.children.clear();
    const abandonedOwners = [...this.providerOwners.values()];
    this.providerOwners.clear();
    this.liveProviderOwners.clear();
    this.host.destroy();
    for (const finish of this.discoveries.values()) {
      finish();
    }
    for (const owner of abandonedOwners) {
      owner.reject(Object.assign(new Error(message), { code: WORKER_CHILD_ABANDONED_CODE }));
    }
    for (const child of abandoned) {
      child.receive({
        type: child.pid === void 0 ? "spawn-error" : "error",
        id: child.id,
        error: { message, code: WORKER_CHILD_ABANDONED_CODE }
      });
    }
  }
};
var shared = replaceWhenStalled(() => new WorkerThreadChildProcessHost());
var workerDisabled = () => process.env.ORCA_CHILD_PROCESS_WORKER_DISABLED === "1";
function spawnProcessOnWorkerThread(spec, host) {
  (0, import_wsl_not_installed_latch2.assertWslNotLatchedAbsent)(spec.program);
  return (host ?? shared()).spawn(spec);
}
function whenSpawnWorkerReady(host) {
  return workerDisabled() ? Promise.resolve(false) : (host ?? shared()).whenReady();
}
function spawnWorkerReadyNow(host) {
  return !workerDisabled() && (host ?? shared()).isReady();
}
function canSpawnOnWorkerThread() {
  return shared().available();
}

// src/main/git/command-runner/process-capture/windows-pid-signal-admission.ts
function processIsGone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH";
  }
}
function processIsLive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
function admitTreeKillPid(pid, site = "git-command-tree-kill") {
  return admitSelfInitiatedTreeKill({ pid, site, scope: "win-taskkill-tree" });
}
function bindWorkerRootCreationTime(child) {
  if (!(child instanceof WorkerThreadChildProcess) || !child.pid) {
    return void 0;
  }
  if (child.creationTimeMs === void 0 && isWindowsProcessStartTimeAvailable()) {
    child.creationTimeMs = readWindowsProcessCreationTime(child.pid);
  }
  return child.creationTimeMs;
}
function readBoundCreationTime(child) {
  return child instanceof WorkerThreadChildProcess ? child.creationTimeMs : void 0;
}
function matchesBoundWindowsIdentity(pid, expectedCreationTimeMs) {
  if (expectedCreationTimeMs === null) {
    return false;
  }
  if (expectedCreationTimeMs !== void 0) {
    return readWindowsProcessCreationTime(pid) === expectedCreationTimeMs;
  }
  return true;
}
function childHasExited(child) {
  return (child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null;
}
function liveWorkerRootPid(root) {
  const live = root instanceof WorkerThreadChildProcess && !root.closed && !childHasExited(root);
  return live ? root.pid || null : null;
}
function killFallbackRoot(root, pidOffLimits = false) {
  try {
    if (root.kill() || pidOffLimits) {
      return;
    }
  } catch {
    return;
  }
  const pid = liveWorkerRootPid(root);
  if (pid && canSignalNumericPid(
    { pid, creationTimeMs: readBoundCreationTime(root) },
    "git-command-tree-kill-fallback"
  )) {
    try {
      process.kill(pid);
    } catch {
    }
  }
}
function canSignalNumericPid(target, site = "git-command-tree-kill") {
  return processIsLive(target.pid) && matchesBoundWindowsIdentity(target.pid, target.creationTimeMs) && admitTreeKillPid(target.pid, site);
}
function mergeTrackedWindowsPidTarget(existing, incoming) {
  if (!existing) {
    return incoming;
  }
  if (existing.creationTimeMs === null || incoming.creationTimeMs === null) {
    return { pid: incoming.pid, creationTimeMs: null };
  }
  if (existing.creationTimeMs === void 0) {
    return incoming;
  }
  if (incoming.creationTimeMs === void 0 || existing.creationTimeMs === incoming.creationTimeMs) {
    return existing;
  }
  return { pid: incoming.pid, creationTimeMs: null };
}
function createTaskkillBatcher(runBatch) {
  const batches = /* @__PURE__ */ new Map();
  return (targets, onWorker) => {
    let batch = batches.get(onWorker);
    if (!batch) {
      const collected = /* @__PURE__ */ new Map();
      const waiters = [];
      batch = { targets: collected, waiters };
      batches.set(onWorker, batch);
      queueMicrotask(() => {
        batches.delete(onWorker);
        const admitted2 = [];
        const admittedPids = /* @__PURE__ */ new Set();
        for (const target of collected.values()) {
          if (canSignalNumericPid(target, "git-command-tree-kill")) {
            admitted2.push(target);
            admittedPids.add(target.pid);
          }
        }
        const settle2 = (ended) => {
          for (const waiter of waiters) {
            const allAdmitted = waiter.pids.every((pid) => admittedPids.has(pid));
            waiter.resolve(allAdmitted ? ended ? "ended" : "failed" : "refused");
          }
        };
        if (admitted2.length === 0) {
          settle2(false);
          return;
        }
        void runBatch(admitted2, onWorker).then(settle2);
      });
    }
    const pids = [];
    for (const target of targets) {
      pids.push(target.pid);
      batch.targets.set(
        target.pid,
        mergeTrackedWindowsPidTarget(batch.targets.get(target.pid), target)
      );
    }
    return new Promise((resolve8) => {
      batch.waiters.push({ pids, resolve: resolve8 });
    });
  };
}

// src/main/git/command-runner/process-capture/windows-abandoned-root-retirement.ts
var ESRCH_CLOCK_SLACK_MS = 1e3;
function abandonedRootEndCheck(pid, boundCreationTimeMs) {
  if (typeof boundCreationTimeMs !== "number") {
    return async () => processIsGone(pid);
  }
  let rootEndedByMs = Number.POSITIVE_INFINITY;
  return async () => {
    const endedByMs = processIsGone(pid) ? Date.now() + ESRCH_CLOCK_SLACK_MS : readWindowsProcessCreationTime(pid);
    if (endedByMs !== null && endedByMs !== boundCreationTimeMs) {
      rootEndedByMs = Math.min(rootEndedByMs, endedByMs);
    }
    if (rootEndedByMs === Number.POSITIVE_INFINITY) {
      return false;
    }
    let rows;
    try {
      rows = await readWindowsProcessIdentityTableFresh();
    } catch {
      return false;
    }
    const clockStepped = rootEndedByMs < boundCreationTimeMs;
    return !rows.some(
      (row) => row.pid === pid && row.creationTimeMs === boundCreationTimeMs || row.ppid === pid && row.creationTimeMs !== void 0 && (clockStepped || row.creationTimeMs >= boundCreationTimeMs && row.creationTimeMs <= rootEndedByMs)
    );
  };
}

// src/main/git/command-runner/process-capture/spawned-command-tree-kill.ts
var WINDOWS_TREE_KILL_WAIT_MS = 2e3;
var WORKER_PID_WAIT_MS = 5e3;
var workerTreeKills = /* @__PURE__ */ new WeakMap();
var batchTaskkill = createTaskkillBatcher(
  (targets, onWorker) => runTaskkill(targets, onWorker).settled
);
function settledTreeKill(ended) {
  return { wait: Promise.resolve(), settled: Promise.resolve(ended) };
}
function killAbandonedWorkerChildTree(child) {
  const pid = child.pid;
  if (process.platform !== "win32" || !pid || childHasExited(child)) {
    return Promise.resolve(true);
  }
  const started = child instanceof WorkerThreadChildProcess && workerTreeKills.get(child);
  if (started) {
    return started.settled;
  }
  const target = { pid, creationTimeMs: readBoundCreationTime(child) };
  if (!processIsLive(pid) || !matchesBoundWindowsIdentity(pid, target.creationTimeMs)) {
    return Promise.resolve(false);
  }
  const kill = batchTaskkill([target], canSpawnOnWorkerThread()).then(
    (outcome) => outcome === "ended"
  );
  if (child instanceof WorkerThreadChildProcess) {
    workerTreeKills.set(child, { wait: kill.then(() => {
    }), settled: kill });
  }
  return kill;
}
var ABANDONED_ROOT_FIRST_CHECK_MS = 1e3;
var ABANDONED_ROOT_MAX_CHECK_MS = 3e4;
function reportWhenAbandonedRootEnds(child, proven, onTerminated) {
  const pid = child.pid;
  const creationTimeMs = readBoundCreationTime(child);
  const rootEnded = pid ? abandonedRootEndCheck(pid, creationTimeMs) : async () => true;
  void proven.then(async (ended) => {
    if (ended || await rootEnded()) {
      onTerminated();
      return;
    }
    const checkAfter = (delayMs) => {
      setTimeout(() => {
        void rootEnded().then((gone) => {
          if (gone) {
            onTerminated();
          } else {
            checkAfter(Math.min(delayMs * 2, ABANDONED_ROOT_MAX_CHECK_MS));
          }
        });
      }, delayMs).unref?.();
    };
    checkAfter(ABANDONED_ROOT_FIRST_CHECK_MS);
  });
}
function endAbandonedWorkerChild(child, onWorkerLost, onTerminated, lifetimeEndsOnLoss = false, ownedPosixGroup = false) {
  if (ownedPosixGroup && child instanceof WorkerThreadChildProcess) {
    endAbandonedWorkerGroup(child, onWorkerLost, onTerminated, lifetimeEndsOnLoss);
    return;
  }
  onWorkerLost?.();
  const killed = killAbandonedWorkerChildTree(child);
  if (lifetimeEndsOnLoss) {
    onTerminated();
    return;
  }
  reportWhenAbandonedRootEnds(child, killed, onTerminated);
}
function killSpawnedCommandTree(child) {
  if (!(child instanceof WorkerThreadChildProcess)) {
    return child.pid ? startTreeKill(child).wait : Promise.resolve();
  }
  child.discardOutput();
  let kill = workerTreeKills.get(child);
  if (!kill) {
    kill = startTreeKill(child);
    workerTreeKills.set(child, kill);
  }
  return kill.wait;
}
function startTreeKill(child) {
  const pid = child.pid;
  if (!pid && process.platform === "win32" && child instanceof WorkerThreadChildProcess) {
    return killOnceWorkerReportsPid(child);
  }
  const creationTimeMs = process.platform === "win32" && !childHasExited(child) ? bindWorkerRootCreationTime(child) : void 0;
  if (!pid || process.platform !== "win32" || childHasExited(child) || !matchesBoundWindowsIdentity(pid, creationTimeMs) || !admitTreeKillPid(pid)) {
    child.kill();
    return settledTreeKill(false);
  }
  return runTaskkill([{ pid, creationTimeMs }], canSpawnOnWorkerThread(), child);
}
function runTaskkill(targets, onWorker, root) {
  const wait = Promise.withResolvers();
  const settled = Promise.withResolvers();
  const handle = { wait: wait.promise, settled: settled.promise };
  let rootPidOffLimits = false;
  const prove = (ended) => {
    wait.resolve();
    settled.resolve(ended);
    if (!ended && root) {
      killFallbackRoot(root, rootPidOffLimits);
    }
  };
  const taskkill = (0, import_windows_system_binary9.windowsSystem32Binary)("taskkill.exe");
  const args = [...targets.flatMap(({ pid }) => ["/pid", String(pid)]), "/t", "/f"];
  let killer;
  try {
    if (onWorker) {
      killer = spawnProcessOnWorkerThread({ program: taskkill, args });
      killer.stdin.end();
      killer.discardOutput();
    } else {
      const native = (0, import_node_child_process.spawn)(taskkill, args, { stdio: "ignore", windowsHide: true });
      if (!native || typeof native.unref !== "function") {
        prove(false);
        return handle;
      }
      native.unref();
      killer = native;
    }
  } catch {
    prove(false);
    return handle;
  }
  let walking = true;
  const timers = [];
  const onRootExit = () => after(import_windows_tree_kill.WINDOWS_TASKKILL_AFTER_ROOT_EXIT_MS, abandonWalk);
  const stopWalking = () => {
    walking = false;
    timers.forEach(clearTimeout);
    killer.removeAllListeners();
    root?.off("exit", onRootExit);
  };
  const finish = (ended) => {
    if (walking) {
      stopWalking();
      prove(ended);
    }
  };
  const abandonWalk = () => {
    killer.kill();
    finish(false);
  };
  const after = (ms, expire) => {
    const timer = setTimeout(expire, ms);
    timer.unref?.();
    timers.push(timer);
  };
  killer.once("error", (error) => {
    if (onWorker && isAbandonedWorkerChildError(error) && walking) {
      const liveRootPid = liveWorkerRootPid(root);
      const rootTarget = liveRootPid !== null ? { pid: liveRootPid, creationTimeMs: readBoundCreationTime(root) } : null;
      const rootExited = root !== void 0 && (childHasExited(root) || root instanceof WorkerThreadChildProcess && root.closed);
      if (!rootExited && (!killer.pid || rootTarget !== null) && (rootTarget === null || canSignalNumericPid(rootTarget, "git-command-tree-kill"))) {
        stopWalking();
        void batchTaskkill(targets, false).then((outcome) => {
          if (outcome === "refused") {
            rootPidOffLimits = true;
          }
          prove(outcome === "ended");
        });
        return;
      }
      rootPidOffLimits = liveRootPid !== null;
    }
    finish(false);
  });
  killer.once("close", (code) => finish(code === 0));
  const startWait = () => {
    if (root) {
      after(WINDOWS_TREE_KILL_WAIT_MS, wait.resolve);
      after(import_windows_tree_kill.WINDOWS_TASKKILL_DEADLINE_MS, abandonWalk);
    } else {
      after(WINDOWS_TREE_KILL_WAIT_MS, abandonWalk);
    }
  };
  if (onWorker) {
    killer.once("spawn", startWait);
  } else {
    startWait();
  }
  root?.once("exit", onRootExit);
  return handle;
}
function killOnceWorkerReportsPid(child) {
  if (child.closed) {
    return settledTreeKill(true);
  }
  child.cancelPendingSpawn();
  const wait = Promise.withResolvers();
  const settled = Promise.withResolvers();
  let done = false;
  const settle2 = (proven) => {
    if (!done) {
      done = true;
      clearTimeout(timer);
      wait.resolve();
      settled.resolve(proven);
    }
  };
  const detach = () => {
    child.off("spawn", onSpawn);
    child.off("close", onClose);
    child.off("error", onError);
  };
  const onSpawn = () => {
    detach();
    clearTimeout(timer);
    const kill = startTreeKill(child);
    workerTreeKills.set(child, kill);
    void kill.wait.then(wait.resolve);
    void kill.settled.then(settle2);
  };
  const onClose = () => {
    detach();
    settle2(true);
  };
  const onError = (error) => {
    if (isAbandonedWorkerChildError(error)) {
      onClose();
    }
  };
  const timer = setTimeout(wait.resolve, WORKER_PID_WAIT_MS);
  child.on("spawn", onSpawn);
  child.on("close", onClose);
  child.on("error", onError);
  return { wait: wait.promise, settled: settled.promise };
}

// src/main/git/command-runner/git-exec-options.ts
var DEFAULT_GIT_MAX_BUFFER = 10 * 1024 * 1024;

// src/main/git/command-runner/process-capture/worker-exec-file.ts
var import_bounded_output_sink = __toESM(require_bounded_output_sink());
var import_node_url = require("node:url");
async function capturesOnWorker(command, options) {
  if (process.platform === "win32") {
    return options.spawnOnWorkerThread !== false && whenSpawnWorkerReady();
  }
  if (options.canStart || hasLocalCommandSelection(command)) {
    return false;
  }
  if (process.platform === "darwin") {
    return options.spawnOnWorkerThread !== false && whenSpawnWorkerReady();
  }
  return options.spawnOnWorkerThread === true ? whenSpawnWorkerReady() : spawnWorkerReadyNow();
}
function observeCapturedOutput(child, { boundOutputAfterExit, onStderr }) {
  if (process.platform === "win32" && boundOutputAfterExit && !(child instanceof WorkerThreadChildProcess)) {
    boundChildOutputAfterExit(child);
  }
  if (!onStderr) {
    return;
  }
  const onData = (chunk) => {
    try {
      onStderr(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
    } catch (error) {
      child.stderr?.off("data", onData);
      console.warn("git stderr observer failed; detaching it", error);
    }
  };
  child.stderr?.on("data", onData);
}
function resolveCaptureEnv(useWorker, options) {
  if (useWorker) {
    return {
      ...options.env !== void 0 ? { env: options.env } : {},
      ...options.gitEnvRecipe ? { gitEnvRecipe: options.gitEnvRecipe } : {}
    };
  }
  const env = options.env !== void 0 ? options.env : options.gitEnvRecipe ? applyGitEnvRecipe(options.gitEnvRecipe) : void 0;
  return env !== void 0 ? { env } : {};
}
function workerExecFile(command, args, options, callback, boundOutputAfterExit) {
  return spawnedExecFile(
    command,
    options,
    callback,
    () => spawnProcessOnWorkerThread({
      program: command,
      args,
      cwd: options.cwd instanceof URL ? (0, import_node_url.fileURLToPath)(options.cwd) : options.cwd,
      ...options.env !== void 0 ? { env: options.env } : {},
      ...options.gitEnvRecipe ? { gitEnvRecipe: options.gitEnvRecipe } : {},
      ...process.platform === "win32" && boundOutputAfterExit ? { boundOutputAfterExit: true } : {},
      ...options.ownedPosixGroup ? { terminationBarrier: true } : {}
    })
  );
}
function spawnedExecFile(command, options, callback, launch) {
  const requested = options.encoding === null ? "buffer" : options.encoding ?? "utf8";
  const encoding = requested.toLowerCase() === "utf-8" ? "utf8" : requested;
  if (encoding !== "buffer" && !Buffer.isEncoding(encoding)) {
    throw new TypeError(`Unsupported output encoding: ${encoding}`);
  }
  const child = launch();
  const stdout = (0, import_bounded_output_sink.createOutputSink)(options.maxBuffer);
  const stderr = (0, import_bounded_output_sink.createOutputSink)(options.maxBuffer);
  const decode = (bytes) => encoding === "buffer" ? bytes : bytes.toString(encoding);
  const read2 = () => ({
    stdout: decode(stdout.buffer()),
    stderr: decode(stderr.buffer())
  });
  options.onCapture?.(read2);
  let completed = false;
  let overflowError = null;
  const finish = (error, captured) => {
    if (completed) {
      return;
    }
    completed = true;
    if (child instanceof WorkerThreadChildProcess) {
      child.discardOutput();
    }
    const output = captured ?? read2();
    callback(error, output.stdout, output.stderr);
  };
  const collect = (sink, chunk) => {
    if (completed) {
      return;
    }
    sink.write(chunk);
    if (sink.truncated() && !overflowError) {
      overflowError = Object.assign(new Error(`${command} output exceeded maxBuffer`), {
        code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
        killed: true
      });
      if (options.onOverflow) {
        const output = read2();
        Object.assign(overflowError, output);
        options.onOverflow(overflowError);
        finish(overflowError, output);
      } else {
        child.kill();
      }
    }
  };
  child.stdout?.on("error", () => {
  });
  child.stderr?.on("error", () => {
  });
  child.stdout?.on("data", (chunk) => collect(stdout, chunk));
  child.stderr?.on("data", (chunk) => collect(stderr, chunk));
  child.on("error", (error) => {
    if (child instanceof WorkerThreadChildProcess && isWorkerChildStdinWriteError(error)) {
      return;
    }
    options.onError?.(error);
    finish(error);
  });
  child.once("close", (code, signal) => {
    if (completed) {
      return;
    }
    if (overflowError || code === 0) {
      finish(overflowError);
      return;
    }
    const stderrBytes = stderr.buffer();
    const stderrText = stderrBytes.toString("utf8");
    const output = {
      stdout: decode(stdout.buffer()),
      stderr: encoding === "utf8" ? stderrText : decode(stderrBytes)
    };
    finish(
      Object.assign(
        new Error(
          options.errorCommand ? `Command failed: ${options.errorCommand}
${stderrText}` : stderrText.trim() || `${command} exited with ${code ?? signal ?? "unknown"}`
        ),
        {
          code,
          signal,
          killed: signal !== null,
          ...options.errorCommand ? { cmd: options.errorCommand } : {}
        }
      ),
      output
    );
  });
  return child;
}

// src/main/git/command-runner/process-capture/exec-file-result-shape.ts
function emptyExecFileOutput(options) {
  return options.encoding === "buffer" || options.encoding === null ? Buffer.alloc(0) : "";
}
function isExecFileResultObject(value) {
  return value !== null && typeof value === "object" && !Buffer.isBuffer(value) && "stdout" in value && "stderr" in value;
}

// src/main/git/command-runner/process-capture/exec-file-capture-to-termination.ts
var import_process_host17 = __toESM(require_run_process());

// src/main/git/command-runner/process-capture/strict-posix-worker-run.ts
var import_process_host16 = __toESM(require_run_process());
var import_process_spec2 = __toESM(require_process_spec());

// src/main/git/command-runner/process-capture/process-spec-worker-launch.ts
var import_process_spec = __toESM(require_process_spec());
var import_windows_tree_kill2 = __toESM(require_windows_tree_kill());
var import_process_tree_termination2 = __toESM(require_process_tree_termination());
function isPlainPiped(spec) {
  const { stdio } = spec;
  const piped = stdio === void 0 || stdio === "pipe" || Array.isArray(stdio) && stdio.length === 3 && stdio.every((entry, fd) => entry === "pipe" || fd === 2 && entry === "overlapped");
  return piped && !spec.detached && !spec.windowsVerbatimArguments && !spec.serialization;
}
function launchProcessSpecOnWindowsWorker(spec, onWorkerLost, onTerminated, lifetimeEndsOnLoss = false, outputCapture = "head", runLimits) {
  if (process.platform !== "win32" || !canSpawnOnWorkerThread()) {
    return null;
  }
  return launchProcessSpecOnWorker(
    spec,
    onWorkerLost,
    onTerminated,
    lifetimeEndsOnLoss,
    outputCapture,
    void 0,
    runLimits
  );
}
function isSupportedPosixWorkerSpec(spec) {
  return process.platform !== "win32" && (spec.terminationBarrier === void 0 || typeof spec.terminationBarrier === "boolean") && !spec.onChildTerminated && isPlainPiped(spec);
}
var WORKER_GROUP_STOP_WAIT_MS = 5e3;
function launchPlainProcessSpecOnPosixWorker(spec, outputCapture = "head", host, onTerminated = () => {
}) {
  return isSupportedPosixWorkerSpec(spec) && spawnWorkerReadyNow(host) ? launchProcessSpecOnWorker(spec, void 0, onTerminated, true, outputCapture, host) : null;
}
function createWorkerOwnedGroup(child) {
  let stopping = false;
  let terminated = false;
  let stopPromise;
  let settleStop;
  let stopTimer;
  const listeners4 = /* @__PURE__ */ new Set();
  const finishStop = (verified) => {
    clearTimeout(stopTimer);
    stopTimer = void 0;
    settleStop?.(verified);
  };
  const notifyTerminated = () => {
    if (terminated) {
      return;
    }
    terminated = true;
    for (const listener of listeners4) {
      listener();
    }
    listeners4.clear();
    finishStop(true);
  };
  child.once("group-terminated", notifyTerminated);
  child.once("group-stop-unverified", () => {
    finishStop(false);
  });
  return {
    onTerminated(listener) {
      if (terminated) {
        listener();
      } else {
        listeners4.add(listener);
      }
    },
    stop() {
      if (stopPromise) {
        return stopPromise;
      }
      stopping = true;
      if (terminated || child.ownedGroupTerminated) {
        notifyTerminated();
        stopPromise = Promise.resolve(true);
        return stopPromise;
      }
      stopPromise = new Promise((resolve8) => {
        settleStop = resolve8;
      });
      if (!child.stopOwnedGroup()) {
        finishStop(false);
      } else {
        stopTimer = setTimeout(() => finishStop(false), WORKER_GROUP_STOP_WAIT_MS);
        stopTimer.unref?.();
      }
      return stopPromise;
    },
    close() {
      if (!stopping) {
        notifyTerminated();
      }
    },
    resolveAbandoned(verified) {
      if (verified) {
        notifyTerminated();
      } else {
        finishStop(false);
      }
    }
  };
}
function launchProcessSpecOnWorker(spec, onWorkerLost, onTerminated, lifetimeEndsOnLoss, outputCapture, host, runLimits) {
  if (!isPlainPiped(spec)) {
    return null;
  }
  const ownedPosixGroup = process.platform !== "win32" && spec.terminationBarrier === true;
  const args = [...spec.args ?? []];
  const startedAt = performance.now();
  const child = spawnProcessOnWorkerThread(
    {
      ...runLimits,
      program: spec.program,
      args,
      cwd: spec.cwd,
      ...spec.env !== void 0 ? { env: spec.env } : {},
      ...spec.stdio?.[2] === "overlapped" ? { overlappedStderr: true } : {},
      ...ownedPosixGroup ? { terminationBarrier: true } : {}
    },
    host
  );
  recordSubprocessSpawn(spec.program, args, performance.now() - startedAt);
  if (outputCapture === "head") {
    const cap = spec.maxOutputBytes ?? import_process_spec.DEFAULT_MAX_OUTPUT_BYTES;
    const hasStderrObserver = Boolean(spec.onStderr) || typeof spec.terminationBarrier === "object" && Boolean(spec.terminationBarrier.observeStderr);
    const discardableStreams = hasStderrObserver ? ["stdout"] : ["stdout", "stderr"];
    for (const stream of discardableStreams) {
      let received = 0;
      const onData = (chunk) => {
        received += chunk.byteLength;
        if (received > cap) {
          child[stream].off("data", onData);
          child.discardOutput(stream);
        }
      };
      child[stream].on("data", onData);
    }
  }
  const ownedGroup = ownedPosixGroup ? createWorkerOwnedGroup(child) : void 0;
  const launched = child;
  child.on("error", (error) => {
    if (child.pid === void 0 || !isAbandonedWorkerChildError(error)) {
      return;
    }
    if (process.platform !== "win32") {
      onWorkerLost?.();
      const exitReported = child.exitCode !== null || child.signalCode !== null;
      if (ownedGroup) {
        if (child.ownedGroupTerminated || exitReported && !child.ownedGroupStopping) {
          onTerminated();
          ownedGroup.resolveAbandoned(true);
          return;
        }
        void (0, import_process_tree_termination2.forceTerminateProcessTree)(launched).catch(() => false).then((ended) => {
          if (ended || lifetimeEndsOnLoss) {
            onTerminated();
          }
          ownedGroup.resolveAbandoned(ended);
        });
        return;
      }
      if (!exitReported) {
        try {
          process.kill(child.pid, "SIGKILL");
        } catch {
        }
      }
      if (lifetimeEndsOnLoss) {
        onTerminated();
      }
      return;
    }
    onWorkerLost?.();
    const stopping = (0, import_windows_tree_kill2.windowsTreeKillFor)(launched);
    const rootExited = child.exitCode !== null || child.signalCode !== null;
    const treeEnded = stopping && !rootExited ? stopping.settled.then((verdict) => verdict === "exited") : killAbandonedWorkerChildTree(child);
    const barrier = spec.terminationBarrier;
    const proven = typeof barrier === "object" ? Promise.all([treeEnded, barrier.force(launched).catch(() => false)]).then(
      ([, guestEnded]) => guestEnded
    ) : treeEnded;
    const verifiedTreeProof = typeof barrier === "object" ? proven : stopping ? stopping.settled.then((verdict) => verdict === "exited") : rootExited ? Promise.resolve(false) : treeEnded;
    void verifiedTreeProof.then((verified) => {
      if (verified) {
        spec.onTreeTerminationVerified?.();
      }
    });
    if (lifetimeEndsOnLoss) {
      onTerminated();
      return;
    }
    if (typeof barrier === "object") {
      void proven.then((guestEnded) => {
        if (guestEnded) {
          onTerminated();
        }
      });
      return;
    }
    reportWhenAbandonedRootEnds(child, proven, onTerminated);
  });
  return {
    child: launched,
    withdrawPendingLaunch: () => {
      if (ownedGroup) {
        void ownedGroup.stop();
      } else {
        child.cancelPendingSpawn();
      }
    },
    ...ownedGroup ? { ownedGroup } : {}
  };
}

// src/main/git/command-runner/process-capture/strict-posix-worker-run.ts
async function waitForSpawnWorkerReady(timeoutMs, signal, host) {
  if (signal?.aborted) {
    return "aborted";
  }
  if (spawnWorkerReadyNow(host)) {
    return "ready";
  }
  return new Promise((resolve8) => {
    let settled = false;
    let timer;
    const finish = (outcome) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve8(outcome);
    };
    const onAbort = () => finish("aborted");
    signal?.addEventListener("abort", onAbort, { once: true });
    if (timeoutMs !== null) {
      timer = setTimeout(() => finish("timed-out"), Math.max(0, timeoutMs));
      timer.unref?.();
    }
    void whenSpawnWorkerReady(host).then(
      (ready) => finish(ready ? "ready" : "unavailable"),
      () => finish("unavailable")
    );
  });
}

// src/main/git/command-runner/process-capture/exec-file-capture-to-termination.ts
var GIT_TERMINATION_BARRIER_FALLBACK_TIMEOUT_MS = 2147e6;
var macHostedCliHost;
function macHostedCliHostFor(options) {
  return process.platform === "darwin" && options.terminationBarrier === void 0 && options.spawnOnWorkerThread !== false && !options.canStart && !options.canDispatch && (!options.onChildTerminated || options.workerLossEndsLifetime === true) && !options.onTreeTerminationVerified && !workerDisabled() ? macHostedCliHost ??= new WorkerThreadChildProcessHost() : void 0;
}
async function waitForMacHost(host, timeoutMs, signal) {
  const startedAt = performance.now();
  const readiness = await waitForSpawnWorkerReady(timeoutMs, signal, host);
  const remaining = timeoutMs === null ? null : timeoutMs - (performance.now() - startedAt);
  const aborted = readiness === "aborted" || signal?.aborted === true;
  return {
    timeoutMs: remaining,
    expired: !aborted && (readiness === "timed-out" || remaining !== null && remaining <= 0)
  };
}
async function execFileCaptureToTermination(command, args, options, termination) {
  const env = options.env !== void 0 ? options.env : options.gitEnvRecipe ? applyGitEnvRecipe(options.gitEnvRecipe) : void 0;
  let program;
  try {
    program = await resolveSelectedLocalCommand(command, {
      env,
      cwd: typeof options.cwd === "string" ? options.cwd : void 0
    });
  } catch (error2) {
    options.onChildTerminated?.();
    options.onTreeTerminationVerified?.();
    throw error2;
  }
  if (options.canStart?.() === false || options.canDispatch?.() === false) {
    options.onChildTerminated?.();
    options.onTreeTerminationVerified?.();
    throw createAbortError();
  }
  const captureBytes = options.encoding === "buffer";
  let terminated = false;
  const reportTerminated = () => {
    if (!terminated) {
      terminated = true;
      options.onChildTerminated?.();
    }
  };
  let treeVerified = false;
  const reportTreeVerified = () => {
    if (!treeVerified) {
      treeVerified = true;
      options.onTreeTerminationVerified?.();
    }
  };
  let guestForce;
  const barrier = termination ? { ...termination, force: (child) => guestForce ??= termination.force(child) } : options.terminationBarrier ?? true;
  const outputCapture = options.allowTruncatedOutput ? "tail" : "head";
  const unfenced = !options.canStart && !options.canDispatch && !options.onChildTerminated && !options.onTreeTerminationVerified;
  let timeoutMs = options.timeout === null ? null : options.timeout ?? GIT_TERMINATION_BARRIER_FALLBACK_TIMEOUT_MS;
  const macHost = macHostedCliHostFor(options);
  let expired = false;
  if (macHost) {
    ;
    ({ timeoutMs, expired } = await waitForMacHost(macHost, timeoutMs, options.signal));
    if (expired) {
      reportTerminated();
    }
  }
  const result = expired ? { code: null, signal: null, stdout: "", stderr: "", timedOut: true } : await (0, import_process_host17.runProcess)(
    {
      program,
      args,
      cwd: typeof options.cwd === "string" ? options.cwd : void 0,
      env,
      timeoutMs,
      maxOutputBytes: options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER,
      captureStdoutAsBytes: captureBytes,
      captureStderrAsBytes: captureBytes,
      signal: options.signal,
      terminationBarrier: barrier,
      onChildTerminated: reportTerminated,
      onTreeTerminationVerified: reportTreeVerified,
      ...options.spawnOnWorkerThread === false ? {} : {
        launch: (spec, captureMode) => launchProcessSpecOnWindowsWorker(
          spec,
          options.onWorkerLost,
          reportTerminated,
          options.workerLossEndsLifetime === true || !options.onChildTerminated,
          captureMode ?? outputCapture
        ) ?? (macHost || unfenced && childProcessHelperActive() ? launchPlainProcessSpecOnPosixWorker(
          { ...spec, onChildTerminated: void 0 },
          captureMode ?? outputCapture,
          macHost,
          reportTerminated
        ) : null)
      },
      ...options.stdin === void 0 ? {} : { input: options.stdin }
    },
    outputCapture
  );
  const stdout = captureBytes ? result.stdoutBytes ?? Buffer.alloc(0) : result.stdout;
  const stderrBytes = result.stderrBytes ?? Buffer.alloc(0);
  const stderr = captureBytes ? termination ? (
    // Why: Latin-1 strips ASCII control markers without changing arbitrary bytes.
    Buffer.from(termination.stripControlOutput(stderrBytes.toString("latin1")), "latin1")
  ) : stderrBytes : termination?.stripControlOutput(result.stderr) ?? result.stderr;
  const truncatedError = result.outputTruncated === true && !options.allowTruncatedOutput;
  if (result.code === 0 && !result.timedOut && !truncatedError && !options.signal?.aborted) {
    return { stdout, stderr, stdoutTruncated: result.stdoutTruncated === true };
  }
  if (result.timedOut && !options.signal?.aborted) {
    options.onDeadlineKill?.();
  }
  const cleanStderr = typeof stderr === "string" ? stderr : stderr.toString("utf8");
  const error = result.timedOut ? options.createTimeoutError?.() ?? new Error(`${command} timed out.`) : new Error(
    options.signal?.aborted ? "The operation was aborted." : truncatedError ? (
      // Reject clipped output: JSON/JSONL consumers could otherwise accept an incomplete result.
      `${command} produced more than ${options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER} bytes of output.`
    ) : cleanStderr.trim() || `${command} exited with ${result.code ?? result.signal ?? "unknown"}.`
  );
  if (options.signal?.aborted) {
    error.name = "AbortError";
  }
  throw Object.assign(error, {
    code: result.code,
    killed: result.timedOut || result.signal !== null || options.signal?.aborted === true,
    signal: result.signal,
    outputTruncated: result.outputTruncated,
    stdout,
    stderr
  });
}

// src/main/git/command-runner/process-capture/exec-file-capture.ts
function execFileCapture(command, args, options) {
  return new Promise((resolve8, reject) => {
    if (options.signal?.aborted) {
      options.onChildTerminated?.();
      reject(createAbortError());
      return;
    }
    let readCapture;
    let settled = false;
    let terminating = false;
    let child = null;
    let groupTermination;
    const ownedPosixGroup = options.ownedPosixGroup === true && process.platform !== "win32";
    let useWorker = false;
    const callerOwnsDeadline = () => useWorker && process.platform === "win32";
    const deadline = options.timeout && options.timeout > 0 ? performance.now() + options.timeout : null;
    let timer = null;
    let terminationReported = false;
    const reportChildTerminated = () => {
      if (!terminationReported) {
        terminationReported = true;
        options.onChildTerminated?.();
      }
    };
    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      options.signal?.removeEventListener("abort", onAbort);
    };
    const finish = (error, stdout = emptyExecFileOutput(options), stderr = emptyExecFileOutput(options)) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (error) {
        const enriched = error;
        enriched.stdout ??= stdout;
        enriched.stderr ??= stderr;
        reject(enriched);
        return;
      }
      resolve8({ stdout, stderr });
    };
    const stop = (error, settleBeforeCleanup = false) => {
      if (settled) {
        return;
      }
      if (terminating) {
        if (settleBeforeCleanup && callerOwnsDeadline()) {
          finish(error);
        }
        return;
      }
      terminating = true;
      if (!child) {
        reportChildTerminated();
        finish(error);
        return;
      }
      if (ownedPosixGroup) {
        const output = isExecFileResultObject(error) ? error : readCapture?.();
        if ("stopOwnedGroup" in child) {
          child.stopOwnedGroup();
          child.discardOutput();
        } else {
          void groupTermination?.stop();
        }
        finish(error, output?.stdout, output?.stderr);
        return;
      }
      void killSpawnedCommandTree(child).then(() => {
        terminating = false;
        finish(error);
      });
      if (settleBeforeCleanup && callerOwnsDeadline()) {
        finish(error);
      }
    };
    const onAbort = () => stop(createAbortError(), true);
    const onDeadline = () => {
      if (!settled && (!terminating || callerOwnsDeadline())) {
        options.onDeadlineKill?.();
        stop(options.createTimeoutError?.() ?? new Error(`${command} timed out.`), true);
      }
    };
    if (options.timeout && options.timeout > 0) {
      timer = setTimeout(onDeadline, options.timeout);
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) {
      onAbort();
    }
    const launch = async () => {
      try {
        useWorker = await capturesOnWorker(command, options);
        if (settled) {
          return;
        }
        const spawnStartedAt = performance.now();
        const captureOptions = {
          cwd: options.cwd,
          // Hide console-subsystem children so frequent Git calls cannot flash or take focus.
          windowsHide: true,
          encoding: options.encoding,
          maxBuffer: options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER,
          ...resolveCaptureEnv(useWorker, options),
          ...ownedPosixGroup ? {
            detached: true,
            ownedPosixGroup: true,
            onOverflow: stop,
            onError: stop,
            ...process.platform !== "darwin" ? { errorCommand: `${command} ${args.join(" ")}` } : {},
            onCapture: (read2) => {
              readCapture = read2;
            }
          } : {}
        };
        const complete = (error, stdout, stderr) => {
          if (terminating) {
            return;
          }
          if (!error && stderr === void 0 && isExecFileResultObject(stdout)) {
            finish(null, stdout.stdout, stdout.stderr);
            return;
          }
          finish(error, stdout, stderr);
        };
        if (!useWorker && process.platform === "darwin") {
          const program = await resolveSelectedLocalCommand(command, {
            env: captureOptions.env,
            cwd: typeof options.cwd === "string" ? options.cwd : void 0
          });
          const selection = await import_native_executable_resolution.nativeExecutableResolver.resolveAsync(program, captureOptions.env);
          if (deadline !== null && performance.now() >= deadline) {
            onDeadline();
          }
          if (settled) {
            return;
          }
          if (options.canStart?.() === false || options.canDispatch?.() === false) {
            reportChildTerminated();
            finish(createAbortError());
            return;
          }
          child = spawnedExecFile(
            command,
            captureOptions,
            complete,
            () => (0, import_native_process_spawn.spawnNativeProcess)(
              program,
              args,
              { ...captureOptions, argv0: command },
              selection,
              recordSubprocessSpawn
            )
          );
        } else {
          if (options.canStart?.() === false || options.canDispatch?.() === false) {
            reportChildTerminated();
            finish(createAbortError());
            return;
          }
          const workerOptions = {
            ...captureOptions,
            ...process.platform !== "darwin" ? { errorCommand: [command, ...args].join(" ") } : {},
            ...process.platform === "win32" ? { onOverflow: stop } : {}
          };
          child = useWorker ? workerExecFile(command, args, workerOptions, complete, options.boundOutputAfterExit) : ownedPosixGroup ? spawnedExecFile(
            command,
            captureOptions,
            complete,
            () => (0, import_native_process_spawn.spawnNativeProcess)(
              command,
              args,
              captureOptions,
              void 0,
              recordSubprocessSpawn
            )
          ) : (0, import_node_child_process2.execFile)(command, args, captureOptions, complete);
          if (useWorker || !ownedPosixGroup) {
            recordSubprocessSpawn(command, args, performance.now() - spawnStartedAt);
          }
        }
      } catch (error) {
        reportChildTerminated();
        finish(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      child.on("error", (error) => {
        if (useWorker && isWorkerChildStdinWriteError(error)) {
          return;
        }
        if (!useWorker && !child?.pid) {
          reportChildTerminated();
        } else if (child && isAbandonedWorkerChildError(error)) {
          endAbandonedWorkerChild(
            child,
            options.onWorkerLost,
            reportChildTerminated,
            options.workerLossEndsLifetime === true || !options.onChildTerminated,
            ownedPosixGroup
          );
        }
        if (!terminating) {
          finish(error);
        }
      });
      if (ownedPosixGroup) {
        if ("stopOwnedGroup" in child) {
          child.once("group-terminated", reportChildTerminated);
          child.once("close", () => {
            if (!terminating) {
              reportChildTerminated();
            }
          });
        } else {
          groupTermination = (0, import_posix_group_termination.createPosixGroupTermination)(child, reportChildTerminated);
          child.once("close", groupTermination.close);
        }
      } else {
        child.once("close", reportChildTerminated);
      }
      observeCapturedOutput(child, options);
      if ("id" in child) {
        if (options.stdin !== void 0) {
          child.stdin.write(options.stdin);
        }
        child.stdin.end();
      } else {
        endSubprocessStdin(child.stdin, options.stdin ?? "");
      }
    };
    void launch().catch((error) => {
      if (!child) {
        reportChildTerminated();
      }
      finish(error instanceof Error ? error : new Error(String(error)));
    });
  });
}

// src/main/git/command-runner/host-routing/git-command-resolution.ts
var import_windows_path_executable2 = __toESM(require_windows_path_executable());

// src/shared/git/compatibility/windows-long-path-git-args.ts
var WINDOWS_LONG_PATH_GIT_ARGS = ["-c", "core.longpaths=true"];
var LONG_PATHS_CONFIG_KEY = /^core\.longpaths(?:=|$)/i;
function withWindowsLongPathGitArgs(args) {
  const subcommandIndex = findGitSubcommandIndex(args);
  if (subcommandIndex === -1 || // A command-line origin in `config --list --show-origin` would defeat the repo-shared config cache.
  args[subcommandIndex] === "config" || hasLeadingGitConfig(args, subcommandIndex, LONG_PATHS_CONFIG_KEY)) {
    return args;
  }
  return [...WINDOWS_LONG_PATH_GIT_ARGS, ...args];
}

// src/shared/git/fetch/git-fetch-auto-maintenance.ts
var GIT_FETCH_SKIP_AUTO_MAINTENANCE_CONFIG_ARGS = [
  "-c",
  "maintenance.auto=false",
  "-c",
  "maintenance.commit-graph.auto=0",
  "-c",
  "gc.auto=0"
];
var AUTO_MAINTENANCE_SUBCOMMANDS = /* @__PURE__ */ new Set(["fetch", "pull"]);
var AUTO_MAINTENANCE_ACTION_SUBCOMMANDS = /* @__PURE__ */ new Set(["remote", "submodule"]);
var AUTO_MAINTENANCE_CONFIG_KEY = /^(?:maintenance\.auto|maintenance\.commit-graph\.auto|gc\.auto)(?:=|$)/i;
function isFetchLikeSubcommand(args, subcommandIndex) {
  const subcommand = args[subcommandIndex];
  if (AUTO_MAINTENANCE_SUBCOMMANDS.has(subcommand)) {
    return true;
  }
  if (!AUTO_MAINTENANCE_ACTION_SUBCOMMANDS.has(subcommand)) {
    return false;
  }
  const action = args.slice(subcommandIndex + 1).find((arg) => !arg.startsWith("-"));
  return action === "update";
}
function withFetchSkipAutoMaintenanceArgs(args) {
  const subcommandIndex = findGitSubcommandIndex(args);
  if (subcommandIndex === -1 || !isFetchLikeSubcommand(args, subcommandIndex)) {
    return args;
  }
  if (hasLeadingGitConfig(args, subcommandIndex, AUTO_MAINTENANCE_CONFIG_KEY)) {
    return args;
  }
  return [...GIT_FETCH_SKIP_AUTO_MAINTENANCE_CONFIG_ARGS, ...args];
}

// src/shared/git/compatibility/git-background-fsmonitor-args.ts
var GIT_DISABLE_FSMONITOR_CONFIG_ARGS = ["-c", "core.fsmonitor="];
var FSMONITOR_CONFIG_KEY = /^core\.fsmonitor(?:=|$)/i;
var ALWAYS_SKIP_FSMONITOR_SUBCOMMANDS = /* @__PURE__ */ new Set(["worktree"]);
function withBackgroundNoFsmonitorArgs(args, admissionTier) {
  const subcommandIndex = findGitSubcommandIndex(args);
  if (subcommandIndex === -1) {
    return args;
  }
  const subcommand = args[subcommandIndex];
  if (subcommand === "config") {
    return args;
  }
  const shouldSkip = admissionTier === "background" || ALWAYS_SKIP_FSMONITOR_SUBCOMMANDS.has(subcommand);
  if (!shouldSkip || hasLeadingGitConfig(args, subcommandIndex, FSMONITOR_CONFIG_KEY)) {
    return args;
  }
  return [...GIT_DISABLE_FSMONITOR_CONFIG_ARGS, ...args];
}

// src/main/git/command-runner/host-routing/wsl-git-read-environment.ts
var import_node_child_process3 = require("node:child_process");
var import_wsl_distro_allowlist = __toESM(require_wsl_distro_allowlist());
var import_windows_system_binary10 = __toESM(require_windows_system_binary());
var PROBE_TIMEOUT_MS2 = 1e4;
var WSL_GIT_READ_ENVIRONMENT_WAIT_MS = 1500;
var PROBE_MAX_BUFFER = 64 * 1024;
var TRANSIENT_PROBE_RETRY_MS = 3e4;
var MAX_WSL_GIT_READ_ENVIRONMENT_DISTROS = 128;
var environmentByDistro = /* @__PURE__ */ new Map();
var settledEnvironmentByDistro = /* @__PURE__ */ new Map();
var transientRetryAfterByDistro = /* @__PURE__ */ new Map();
function touchDistroState(distro) {
  const settled = settledEnvironmentByDistro.get(distro);
  if (settledEnvironmentByDistro.has(distro)) {
    settledEnvironmentByDistro.delete(distro);
    settledEnvironmentByDistro.set(distro, settled ?? null);
  }
  while (settledEnvironmentByDistro.size > MAX_WSL_GIT_READ_ENVIRONMENT_DISTROS) {
    const oldest = settledEnvironmentByDistro.keys().next().value;
    if (oldest === void 0) {
      break;
    }
    settledEnvironmentByDistro.delete(oldest);
    environmentByDistro.delete(oldest);
    transientRetryAfterByDistro.delete(oldest);
  }
  while (environmentByDistro.size > MAX_WSL_GIT_READ_ENVIRONMENT_DISTROS) {
    const oldest = environmentByDistro.keys().next().value;
    if (oldest === void 0) {
      break;
    }
    environmentByDistro.delete(oldest);
    settledEnvironmentByDistro.delete(oldest);
    transientRetryAfterByDistro.delete(oldest);
  }
}
function parseProbe(payload) {
  if (payload === null) {
    return null;
  }
  const fields = payload.split("\0");
  const path6 = fields[0] ?? "";
  const gitPath = fields[1] ?? "";
  const home = fields[2] ?? "";
  if (!path6.includes("/") || path6.length > 32768 || !gitPath.startsWith("/") || gitPath.includes("\n") || gitPath.includes("\r") || !home.startsWith("/") || home.includes("\n") || home.includes("\r")) {
    return null;
  }
  return { gitPath, home, path: path6 };
}
function probeWslGitReadEnvironment(distro) {
  const probeCommand = [
    "_orca_git_path=$(command -v git 2>/dev/null || true)",
    'case "$_orca_git_path" in /*) [ -x "$_orca_git_path" ] || exit 127 ;; *) exit 127 ;; esac',
    'if [ -n "${XDG_CONFIG_HOME:-}" ] || [ -n "${LD_LIBRARY_PATH:-}" ] || env | grep -q \'^GIT_\'; then exit 78; fi',
    `printf '%s\\0%s\\0%s' "$PATH" "$_orca_git_path" "$HOME"`
  ].join("\n");
  const captured = buildWslCapturedLoginShellCommand(probeCommand);
  const args = buildWslExecArgs(distro, ["sh", "-lc", captured.command]);
  const wslExe = (0, import_windows_system_binary10.windowsSystem32Binary)("wsl.exe");
  return new Promise((resolve8) => {
    try {
      (0, import_wsl_distro_allowlist.assertWslDistroAllowed)(wslExe, args);
    } catch {
      resolve8({ kind: "rejected" });
      return;
    }
    (0, import_node_child_process3.execFile)(
      wslExe,
      args,
      {
        encoding: "utf8",
        maxBuffer: PROBE_MAX_BUFFER,
        timeout: PROBE_TIMEOUT_MS2,
        windowsHide: true,
        cwd: resolveWslInteropSpawnCwd()
      },
      (error, stdout) => {
        if (error) {
          const code = error.code;
          resolve8(code === 78 || code === 127 ? { kind: "rejected" } : { kind: "transient" });
          return;
        }
        const environment = parseProbe(captured.readStdout(String(stdout)));
        resolve8(environment ? { kind: "resolved", environment } : { kind: "rejected" });
      }
    );
  });
}
function getWslGitReadEnvironment(distro) {
  const retryAfter2 = transientRetryAfterByDistro.get(distro);
  if (retryAfter2 !== void 0 && Date.now() >= retryAfter2) {
    environmentByDistro.delete(distro);
    settledEnvironmentByDistro.delete(distro);
    transientRetryAfterByDistro.delete(distro);
  }
  let environment = environmentByDistro.get(distro);
  if (!environment) {
    environment = probeWslGitReadEnvironment(distro).then((outcome) => {
      if (environmentByDistro.get(distro) !== environment) {
        return outcome.kind === "resolved" ? outcome.environment : null;
      }
      if (outcome.kind === "resolved") {
        settledEnvironmentByDistro.set(distro, outcome.environment);
        touchDistroState(distro);
        transientRetryAfterByDistro.delete(distro);
        return outcome.environment;
      }
      settledEnvironmentByDistro.set(distro, null);
      touchDistroState(distro);
      if (outcome.kind === "transient") {
        transientRetryAfterByDistro.set(distro, Date.now() + TRANSIENT_PROBE_RETRY_MS);
      }
      return null;
    });
    environmentByDistro.set(distro, environment);
    touchDistroState(distro);
  }
  touchDistroState(distro);
  return environment;
}
function peekWslGitReadEnvironment(distro) {
  return settledEnvironmentByDistro.get(distro);
}
function isWslGitReadEnvironmentSettled(distro) {
  return settledEnvironmentByDistro.has(distro);
}
function invalidateWslGitReadEnvironment(distro) {
  environmentByDistro.delete(distro);
  settledEnvironmentByDistro.delete(distro);
  transientRetryAfterByDistro.delete(distro);
}
function disableWslGitReadEnvironment(distro) {
  environmentByDistro.set(distro, Promise.resolve(null));
  settledEnvironmentByDistro.set(distro, null);
  touchDistroState(distro);
  transientRetryAfterByDistro.delete(distro);
}

// src/main/git/command-runner/host-routing/wsl-command-resolution.ts
var import_wsl_distro_allowlist2 = __toESM(require_wsl_distro_allowlist());
var import_windows_path_executable = __toESM(require_windows_path_executable());
var import_windows_system_binary11 = __toESM(require_windows_system_binary());

// src/main/git/command-runner/process-capture/wsl-process-group-termination.ts
var import_node_crypto4 = require("node:crypto");

// src/main/wsl/filesystem/wsl-unc-access-gate.ts
var import_node_async_hooks8 = require("node:async_hooks");

// src/main/wsl/filesystem/wsl-stopped-distro-hold.ts
var WSL_STOPPED_DISTRO_HOLD_MS = 6e4;
var holds = /* @__PURE__ */ new Map();
var holdsEnded = 0;
var unsubscribe = null;
function key(distro) {
  return distro.trim().toLowerCase();
}
function isWslDistroStoppedHeld(distro) {
  const until = holds.get(key(distro));
  if (until === void 0) {
    return false;
  }
  if (until > Date.now() && !wasWslDistroLastSeenRunningSettled(distro)) {
    return true;
  }
  release([distro]);
  return false;
}
function holdWslDistroStopped(distro) {
  holds.set(key(distro), Date.now() + WSL_STOPPED_DISTRO_HOLD_MS);
  unsubscribe ??= subscribe();
}
function subscribe() {
  const stopNotes = onWslDistroGateNote((note) => {
    if (note.kind === "woken") {
      release([note.distro]);
    }
  });
  const stopRunning = onConfirmedRunningWslDistros(
    (distros) => release(distros.filter((distro) => wasWslDistroLastSeenRunningSettled(distro)))
  );
  return () => {
    stopNotes();
    stopRunning();
  };
}
function release(distros) {
  for (const distro of distros) {
    if (holds.delete(key(distro))) {
      holdsEnded += 1;
    }
  }
  if (holds.size === 0 && unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
}

// src/main/wsl/discovery/wsl-distro-seen-running.ts
var seenRunningAt = /* @__PURE__ */ new Map();
function wasWslDistroSeenRunningWithin(distro, maxAgeMs) {
  const seenAt = seenRunningAt.get(wslStopWindowKey(distro));
  return seenAt !== void 0 && performance.now() - seenAt <= maxAgeMs && seenAt >= confirmedWslRunningFloor(distro);
}

// src/main/wsl/filesystem/wsl-path-blocked-distro.ts
var WSL_UNC_RUNNING_LEASE_MS = 15e3;
async function blockedDistro(distro, leaseMs, fresh) {
  if (!distro || isWslUserActFor(distro)) {
    return null;
  }
  if (!fresh && isWslDistroStoppedHeld(distro)) {
    return { distro, state: "stopped" };
  }
  if (!fresh && wasWslDistroSeenRunningWithin(distro, leaseMs)) {
    return null;
  }
  const readStartedAt = performance.now();
  const state = await readWslDistroRunningState(distro, {
    startedAfter: performance.now() - leaseMs,
    retryUnverifiable: true
  });
  const bootMs = Math.max(WSL_UNC_RUNNING_LEASE_MS, leaseMs);
  const wokenSince = Math.min(readStartedAt, performance.now() - leaseMs - bootMs);
  if (state === "stopped" && !wasWslDistroWokenSince(distro, wokenSince)) {
    holdWslDistroStopped(distro);
  }
  return state === "running" ? null : { distro, state };
}
async function blockedWslDistroForPath(path6, wslDistro, options = {}) {
  if (process.platform !== "win32") {
    return null;
  }
  const offline2 = wslBridgeOfflineSubjectOfPath(path6);
  if (offline2) {
    return { ...offline2, state: "offline" };
  }
  const leaseMs = options.leaseMs ?? WSL_UNC_RUNNING_LEASE_MS;
  const fresh = options.fresh === true;
  const uncDistro = parseWslUncPath(path6)?.distro;
  let pathDistro = uncDistro ?? wslMappedDriveDistroForPath(path6);
  let blocked = await blockedDistro(pathDistro, leaseMs, fresh);
  if (pathDistro && !uncDistro) {
    await (blocked && !isWslMappedDriveHeld(path6) ? reverifyWslMappedDriveFromGate(path6) : confirmWslMappedDriveLetterFromGate(path6));
    const current = wslMappedDriveDistroForPath(path6);
    if (blocked || current !== pathDistro) {
      pathDistro = current;
      blocked = await blockedDistro(pathDistro, leaseMs, fresh);
    }
    if (!blocked && pathDistro && isWslMappedDriveHeld(path6) && !isWslUserActFor(pathDistro)) {
      blocked = { distro: pathDistro, state: "unverifiable" };
    }
  }
  const runtimeDistro = wslDistro && wslDistro !== pathDistro ? wslDistro : null;
  return blocked ?? await blockedDistro(runtimeDistro, leaseMs, fresh);
}

// src/main/wsl/filesystem/wsl-unc-access-gate.ts
function wslDistroForPath(path6, wslDistro) {
  if (process.platform !== "win32") {
    return null;
  }
  const pathDistro = parseWslUncPath(path6)?.distro ?? wslMappedDriveDistroForPath(path6);
  if (!pathDistro) {
    recheckWslMappedDriveFromGate(path6);
  }
  return pathDistro ?? wslDistro ?? null;
}
function wslGitRuntimeDistro(path6) {
  if (parseWslUncPath(path6) || wslMappedDriveDistroForPath(path6)) {
    return null;
  }
  return localGitRuntimeDistro(path6) ?? null;
}
function wslGitDistroForPath(path6) {
  return wslDistroForPath(path6, wslGitRuntimeDistro(path6));
}
var passiveRead = new import_node_async_hooks8.AsyncLocalStorage();

// src/main/git/command-runner/process-capture/wsl-process-group-termination.ts
var GUEST_TERMINATION_ATTEMPTS = 40;
var GUEST_TERMINATION_INTERVAL_SECONDS = "0.025";
var GUEST_TERMINATION_COMMAND_TIMEOUT_MS = 5e3;
function createWslProcessGroupTermination(distro) {
  const marker = `__ORCA_WSL_PROCESS_GROUP_${(0, import_node_crypto4.randomUUID)()}__=`;
  let processGroupId = null;
  let groupObservedAt = -Infinity;
  let stderrTail = "";
  const observeStderr = (chunk) => {
    const combined = `${stderrTail}${chunk.toString()}`;
    const match = combined.match(new RegExp(`${marker}(\\d+)\\r?\\n`));
    stderrTail = combined.slice(-512);
    const parsed = match ? Number(match[1]) : 0;
    if (Number.isSafeInteger(parsed) && parsed > 1) {
      processGroupId = parsed;
      groupObservedAt = performance.now();
    }
  };
  const terminate = async (signal) => {
    if (processGroupId === null) {
      return false;
    }
    if (wslDistroForPath("", distro) && !isWslUserActFor(distro)) {
      const state = await readWslDistroRunningState(distro, {
        startedAfter: Math.max(groupObservedAt, performance.now() - WSL_UNC_RUNNING_LEASE_MS),
        retryUnverifiable: true
      });
      if (state !== "running") {
        return state === "stopped";
      }
    }
    const script = [
      "_orca_group=$1",
      `kill -${signal} "-$_orca_group" 2>/dev/null || :`,
      "_orca_attempt=0",
      'while kill -0 "-$_orca_group" 2>/dev/null; do',
      `  [ "$_orca_attempt" -ge ${GUEST_TERMINATION_ATTEMPTS} ] && exit 1`,
      "  _orca_attempt=$((_orca_attempt + 1))",
      `  sleep ${GUEST_TERMINATION_INTERVAL_SECONDS}`,
      "done"
    ].join("\n");
    const result = await runWslProcess({
      script,
      args: [String(processGroupId)],
      distro,
      loginPath: "none",
      timeoutMs: GUEST_TERMINATION_COMMAND_TIMEOUT_MS,
      maxOutputBytes: 1024
    });
    return result.code === 0 && !result.timedOut;
  };
  return {
    observeStderr,
    signal: () => terminate("TERM"),
    force: () => terminate("KILL"),
    wrapGuestArgs: (args) => {
      const reportGroup = [
        `printf '%s%s\\n' ${quotePosixShell(marker)} "$$" >&2`,
        'exec "$@"'
      ].join("\n");
      const script = [
        "if setsid --wait true 2>/dev/null; then",
        `  exec setsid --wait sh -c ${quotePosixShell(reportGroup)} orca-wsl-process-group "$@"`,
        "fi",
        'exec "$@"'
      ].join("\n");
      return ["sh", "-c", script, "orca-wsl-process-group", ...args];
    },
    stripControlOutput: (stderr) => stderr.replace(new RegExp(`${marker}\\d+\\r?\\n?`, "g"), "")
  };
}

// src/main/git/command-runner/host-routing/wsl-command-env-prefix.ts
function wslGitObjectStorePrefix(env) {
  const objectDirectory = env?.GIT_OBJECT_DIRECTORY;
  const alternates = env?.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  if (objectDirectory === void 0 || alternates === void 0 || objectDirectory === process.env.GIT_OBJECT_DIRECTORY) {
    return "";
  }
  return `GIT_OBJECT_DIRECTORY=${quotePosixShell(objectDirectory)} GIT_ALTERNATE_OBJECT_DIRECTORIES="\${GIT_ALTERNATE_OBJECT_DIRECTORIES:+$GIT_ALTERNATE_OBJECT_DIRECTORIES:}"${quotePosixShell(alternates)} `;
}

// src/main/git/command-runner/host-routing/wsl-command-resolution.ts
var WSL_GIT_ZERO_RESET_ENV_KEYS = [
  "GIT_OPTIONAL_LOCKS",
  ...Object.keys(PATHSPEC_MODE_RESET_GIT_ENV)
];
var WSL_GIT_ZERO_RESET_ENV_KEY_SET = new Set(WSL_GIT_ZERO_RESET_ENV_KEYS);
var WSL_DIRECT_GIT_FORWARDED_ENV = [
  ...WSL_GIT_ZERO_RESET_ENV_KEYS,
  "GIT_INDEX_FILE",
  ...Object.keys(CHECKPOINT_IDENTITY_GIT_ENV),
  ...Object.keys(OFFLINE_GIT_ENV)
];
var OFFLINE_GIT_ENV_VALUES = OFFLINE_GIT_ENV;
function wslGitForwardedEnvValue(key2, env) {
  const value = env?.[key2];
  if (value === void 0) {
    return null;
  }
  if (value !== process.env[key2] || // Forward explicit `'0'` resets even when the host matches so WSL guest profiles cannot override them.
  value === "0" && WSL_GIT_ZERO_RESET_ENV_KEY_SET.has(key2) || Object.hasOwn(OFFLINE_GIT_ENV_VALUES, key2) && value === OFFLINE_GIT_ENV_VALUES[key2]) {
    return value;
  }
  return null;
}
function wslGitEnvPrefix(env, checkpoint = false) {
  if (!env) {
    return "";
  }
  let prefix = "";
  for (const key2 of WSL_DIRECT_GIT_FORWARDED_ENV) {
    const value = checkpoint && Object.hasOwn(CHECKPOINT_IDENTITY_GIT_ENV, key2) ? env[key2] ?? null : wslGitForwardedEnvValue(key2, env);
    if (value !== null) {
      prefix += `${key2}=${quotePosixShell(value)} `;
    }
  }
  return prefix;
}
var GIT_OUTPUT_LOCALE_SHELL_PREFIX = Object.entries(UNTRANSLATED_GIT_OUTPUT_ENV).map(([key2, value]) => `${key2}=${value}`).join(" ");
var GIT_OUTPUT_LOCALE_ENV_ARGS = Object.entries(UNTRANSLATED_GIT_OUTPUT_ENV).map(
  ([key2, value]) => `${key2}=${value}`
);
var GH_NON_INTERACTIVE_SHELL_PREFIX = "GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1 GH_NO_EXTENSION_UPDATE_NOTIFIER=1 GH_SPINNER_DISABLED=1 GH_PAGER='' NO_COLOR=1 CLICOLOR_FORCE=0 GH_FORCE_TTY='' GH_DEBUG='' ";
function resolveCommand(command, args, cwd, wslDistroOverride, options = {}) {
  if (process.platform !== "win32") {
    return { binary: command, command, args, cwd, wsl: null, wslMode: null };
  }
  assertWslBridgePathOnline(cwd);
  const cwdWsl = cwd ? parseWslPath(cwd) : null;
  const wsl = cwdWsl ?? (wslDistroOverride ? { distro: wslDistroOverride, linuxPath: "" } : null);
  if (!wsl) {
    return {
      binary: options.skipWindowsPathResolution ? command : (0, import_windows_path_executable.resolveWindowsPathExecutable)(command, options.env),
      command,
      args: command === "git" ? withWindowsLongPathGitArgs(args) : args,
      cwd,
      wsl: null,
      wslMode: null
    };
  }
  const wslExe = (0, import_windows_system_binary11.windowsSystem32Binary)("wsl.exe");
  (0, import_wsl_distro_allowlist2.assertWslDistroAllowed)(wslExe, ["-d", wsl.distro]);
  noteWslDistroLaunched(wsl.distro);
  const hostCwd = cwdWsl ? null : cwd && wslDistroOverride ? cwd : null;
  const cwdFailureExitCode = options.cwdFailureExitCode ?? (command === "git" ? 128 : 1);
  const literals = new Set(options.literalArgIndices);
  const guestArgs = args.map(
    (arg, index) => literals.has(index) ? arg : translateUncArgForWsl(arg)
  );
  const guest = wslGuestShellPaths(
    hostCwd === null ? guestArgs : [hostCwd, ...guestArgs],
    cwdFailureExitCode,
    hostCwd === null ? literals : new Set([...literals].map((index) => index + 1))
  );
  const cwdWord = cwdWsl ? quotePosixShell(cwdWsl.linuxPath) : hostCwd === null ? null : guest.words[0];
  const escapedArgs = hostCwd === null ? guest.words : guest.words.slice(1);
  const localePrefix = command === "git" ? `${GIT_OUTPUT_LOCALE_SHELL_PREFIX} ${wslGitObjectStorePrefix(options.env)}${wslGitEnvPrefix(options.env, options.wslCheckpointIdentity)}` : command === "gh" ? `${GH_NON_INTERACTIVE_SHELL_PREFIX}GH_TELEMETRY=${quotePosixShell(options.env?.GH_TELEMETRY ?? "false")} ` : "";
  const editorPrefix = command === "git" && options.env?.GIT_EDITOR !== void 0 ? `GIT_EDITOR=${quotePosixShell(options.env.GIT_EDITOR)} ` : "";
  const escapedCommand = options.wslShellCommand ?? quotePosixShell(command);
  const invocation = `${localePrefix}${editorPrefix}${escapedCommand} ${escapedArgs.join(" ")}`;
  const enterCwd = cwdWord ? options.cwdFailureExitCode === void 0 ? `cd ${cwdWord} && ` : `cd ${cwdWord} || exit ${Math.trunc(options.cwdFailureExitCode)}; ` : "";
  const shellCmd = `${guest.prelude}${enterCwd}${invocation}`;
  const wslSpawnCwd = resolveWslInteropSpawnCwd();
  if (command === "git" && options.wslGitReadEnvironment) {
    const directArgv = [
      "/usr/bin/env",
      `PATH=${options.wslGitReadEnvironment.path}`,
      `HOME=${options.wslGitReadEnvironment.home}`,
      ...GIT_OUTPUT_LOCALE_ENV_ARGS,
      ...options.env?.GIT_EDITOR !== void 0 ? [`GIT_EDITOR=${options.env.GIT_EDITOR}`] : [],
      ...WSL_DIRECT_GIT_FORWARDED_ENV.flatMap((key2) => {
        const value = wslGitForwardedEnvValue(key2, options.env);
        return value !== null ? [`${key2}=${value}`] : [];
      }),
      options.wslGitReadEnvironment.gitPath
    ];
    const viaShell = Boolean(guest.prelude) || guestArgs.includes("");
    const guestArgv = viaShell ? [
      "/bin/sh",
      "-c",
      `${guest.prelude}exec ${[
        ...directArgv.map(quotePosixShell),
        ...cwdWord ? ["-C", cwdWord] : [],
        ...escapedArgs
      ].join(" ")}`
    ] : [
      ...directArgv,
      ...cwdWsl ? ["-C", cwdWsl.linuxPath] : hostCwd ? ["-C", hostCwd] : [],
      ...guestArgs
    ];
    return withWslProcessGroupTermination(
      {
        binary: wslExe,
        args: ["-d", wsl.distro, "--exec", ...guestArgv],
        cwd: wslSpawnCwd,
        wsl,
        wslMode: "direct-git"
      },
      options.terminationBarrier
    );
  }
  const base = { binary: wslExe, cwd: wslSpawnCwd, wsl };
  if (options.useWslLoginShell) {
    if (options.captureLoginShellOutput) {
      const captured = buildWslCapturedLoginShellCommand(shellCmd);
      return withWslProcessGroupTermination(
        {
          ...base,
          args: buildWslExecArgs(wsl.distro, ["sh", "-lc", captured.command]),
          wslMode: "login-shell",
          captured
        },
        options.terminationBarrier
      );
    }
    return withWslProcessGroupTermination(
      {
        ...base,
        args: buildWslExecArgs(wsl.distro, ["sh", "-lc", buildWslLoginShellCommand(shellCmd)]),
        wslMode: "login-shell"
      },
      options.terminationBarrier
    );
  }
  return withWslProcessGroupTermination(
    {
      ...base,
      args: buildWslExecArgs(wsl.distro, ["bash", "-c", shellCmd]),
      wslMode: "non-login-shell"
    },
    options.terminationBarrier
  );
}
function withWslProcessGroupTermination(command, enabled2) {
  if (!enabled2 || !command.wsl) {
    return command;
  }
  const execIndex = command.args.indexOf("--exec");
  if (execIndex === -1) {
    return command;
  }
  const termination = createWslProcessGroupTermination(command.wsl.distro);
  return {
    ...command,
    args: [
      ...command.args.slice(0, execIndex + 1),
      ...termination.wrapGuestArgs(command.args.slice(execIndex + 1))
    ],
    termination
  };
}

// src/main/git/command-runner/host-routing/git-command-resolution.ts
function spawnGitArgs(args, options) {
  const withMaintenance = options.timeout !== void 0 || options.signal !== void 0 ? withFetchSkipAutoMaintenanceArgs(args) : args;
  return options.useConfiguredFsmonitor ? withMaintenance : withBackgroundNoFsmonitorArgs(withMaintenance, options.admissionTier);
}
function wslGitArgs(args, options) {
  return withWslWindowsCheckoutGitConfig(
    spawnGitArgs(args, options),
    options.cwd,
    options.wslDistro
  );
}
function resolveGitCommand(args, options, forceLoginShell = false, captureLoginShellOutput = false, skipWindowsPathResolution = false) {
  assertWslBridgePathOnline(options.cwd);
  if (usesHostGitForWslLinkedWorktree(options.cwd, options.wslDistro)) {
    return {
      binary: skipWindowsPathResolution ? "git" : (0, import_windows_path_executable2.resolveWindowsPathExecutable)("git", options.env),
      args: withWindowsLongPathGitArgs(spawnGitArgs(args, options)),
      cwd: options.cwd,
      wsl: null,
      wslMode: null
    };
  }
  const distro = directWslGitReadDistro(args, options, forceLoginShell);
  if (distro) {
    const environment = peekWslGitReadEnvironment(distro);
    if (environment) {
      return resolveCommand("git", wslGitArgs(args, options), options.cwd, distro, {
        wslGitReadEnvironment: environment,
        env: options.env,
        terminationBarrier: Boolean(options.terminationBarrier)
      });
    }
    void getWslGitReadEnvironment(distro);
  }
  return resolveGitCommandWithoutProbe(
    args,
    options,
    captureLoginShellOutput,
    skipWindowsPathResolution
  );
}
async function withAsyncWindowsGitBinary(resolved3, env) {
  if (process.platform !== "win32" || resolved3.wsl !== null) {
    return resolved3;
  }
  return { ...resolved3, binary: await (0, import_windows_path_executable2.resolveWindowsPathExecutableAsync)("git", env) };
}
function resolveGitCommandAsync(args, options, forceLoginShell = false, captureLoginShellOutput = false) {
  const resolved3 = resolveGitCommand(args, options, forceLoginShell, captureLoginShellOutput, true);
  return withAsyncWindowsGitBinary(resolved3, options.env);
}
function directWslGitReadDistro(args, options, forceLoginShell) {
  if (forceLoginShell || !shouldAttemptWslDirectGit(args, options)) {
    return null;
  }
  return wslDistroForCommand(options.cwd, options.wslDistro);
}
function shouldAttemptWslDirectGit(args, options) {
  return Boolean(
    process.platform === "win32" && // Known reads need no login environment; explicit callers may also opt in.
    (options.preferWslDirectGit || isWslDirectGitReadCommand(args)) && !options.useConfiguredSshCommandForNetwork && !Object.entries(options.env ?? {}).some(
      ([key2, value]) => key2.startsWith("GIT_") && !WSL_DIRECT_GIT_FORWARDED_ENV.includes(key2) && value !== process.env[key2]
    )
  );
}
function pendingWslDirectGitReadEnvironment(args, options) {
  const distro = directWslGitReadDistro(args, options, false);
  if (!distro || isWslGitReadEnvironmentSettled(distro) || options.signal?.aborted) {
    return null;
  }
  return withTimeout(
    waitForPromiseWithSignal(getWslGitReadEnvironment(distro), options.signal),
    WSL_GIT_READ_ENVIRONMENT_WAIT_MS,
    null
  );
}
function buildGitCommandWithoutProbe(args, options, captureLoginShellOutput, skipWindowsPathResolution) {
  return resolveCommand("git", wslGitArgs(args, options), options.cwd, options.wslDistro, {
    useWslLoginShell: Boolean(options.wslDistro),
    wslCheckpointIdentity: options.wslCheckpointIdentity,
    captureLoginShellOutput,
    env: options.env,
    terminationBarrier: Boolean(options.terminationBarrier),
    ...skipWindowsPathResolution ? { skipWindowsPathResolution: true } : {}
  });
}
function resolveGitCommandWithoutProbe(args, options, captureLoginShellOutput = false, skipWindowsPathResolution = false) {
  return buildGitCommandWithoutProbe(
    args,
    options,
    captureLoginShellOutput,
    skipWindowsPathResolution
  );
}
function resolveGitCommandWithoutProbeAsync(args, options, captureLoginShellOutput = false) {
  return withAsyncWindowsGitBinary(
    buildGitCommandWithoutProbe(args, options, captureLoginShellOutput, true),
    options.env
  );
}
function isDirectWslGitNotFound(error, resolved3) {
  if (resolved3.wslMode !== "direct-git" || !error || typeof error !== "object") {
    return false;
  }
  const { code, stderr } = error;
  const message = typeof stderr === "string" ? stderr : String(stderr ?? "");
  return code === 127 && (message.includes("not found") || message.includes("No such file"));
}
function directWslGitExitCode(error, resolved3) {
  if (resolved3.wslMode !== "direct-git" || !error || typeof error !== "object") {
    return null;
  }
  const code = error.code;
  return typeof code === "number" ? code : null;
}
function isMissingShowRef(error) {
  if (!error || typeof error !== "object") {
    return false;
  }
  const { code, stderr } = error;
  return code === 2 && /(?:^|\n)error: reference does not exist$/u.test(String(stderr).trimEnd());
}
function isQuietGitControlFlowExit(error) {
  if (!error || typeof error !== "object") {
    return false;
  }
  const record = error;
  if (record.code !== 1) {
    return false;
  }
  const stderr = record.stderr;
  return stderr !== void 0 && stderr !== null && String(stderr).trim().length === 0;
}
function invalidateMissingDirectWslGit(error, resolved3) {
  const isMissing = isDirectWslGitNotFound(error, resolved3);
  if (isMissing && resolved3.wsl) {
    invalidateWslGitReadEnvironment(resolved3.wsl.distro);
  }
  return isMissing;
}
function disableDirectWslGitAfterSuccessfulFallback(wasMissing, resolved3) {
  if (!wasMissing && resolved3.wsl) {
    disableWslGitReadEnvironment(resolved3.wsl.distro);
  }
}

// src/main/git/command-runner/host-routing/windows-host-git-environment.ts
var waitForWindowsHostGitEnvironment = null;
function refreshWindowsHostPath(env) {
  if (!env) {
    return void 0;
  }
  const currentPath = process.env.Path ?? process.env.PATH;
  if (currentPath === void 0) {
    return env;
  }
  const pathKeys = Object.keys(env).filter((key2) => key2.toLowerCase() === "path");
  if (pathKeys.length > 0 && pathKeys.every((key2) => env[key2] === currentPath)) {
    return env;
  }
  const next = { ...env };
  if (pathKeys.length === 0) {
    next[process.env.Path === void 0 ? "PATH" : "Path"] = currentPath;
  } else {
    for (const key2 of pathKeys) {
      next[key2] = currentPath;
    }
  }
  return next;
}
function prepareWindowsHostGitEnvironment(resolved3, env, signal) {
  if (process.platform !== "win32" || resolved3.wsl !== null || waitForWindowsHostGitEnvironment === null) {
    return null;
  }
  const ready = waitForWindowsHostGitEnvironment().then(() => refreshWindowsHostPath(env));
  if (!signal) {
    return ready;
  }
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve8, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    ready.then(
      (value) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        resolve8(value);
      },
      (error) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        reject(error);
      }
    );
  });
}

// src/shared/git/commands/git-ssh-policy-env.ts
var GIT_SSH_CONFIG_ARGS = [
  "config",
  "--null",
  "--get-regexp",
  "^(core\\.sshcommand|ssh\\.variant)$"
];
function parseGitSshConfig(stdout) {
  let command = "";
  let variant;
  for (const entry of stdout.split("\0")) {
    const separator = entry.indexOf("\n");
    const key2 = entry.slice(0, separator);
    const value = entry.slice(separator + 1);
    if (key2 === "core.sshcommand") {
      command = value;
    }
    if (key2 === "ssh.variant") {
      variant = value;
    }
  }
  return { command, variant };
}
function commandBasename(command) {
  const pieces = command.split(/[\\/]+/);
  return pieces.at(-1)?.toLowerCase() ?? command.toLowerCase();
}
function isMergeableOpenSshCommand(command) {
  const basename6 = commandBasename(command);
  return basename6 === "ssh" || basename6 === "ssh.exe";
}
function containsShellExpansionSyntax(command) {
  return /[$#*?[\]{}\r\n]/.test(command) || /(?:^|\s)['"]~/.test(command) || command.includes("\\~");
}
function containsShellControlSyntax(command) {
  let quote = null;
  let escaped = false;
  for (const char of command) {
    if (escaped) {
      escaped = false;
    } else if (quote === "'") {
      if (char === quote) {
        quote = null;
      }
    } else if (char === "\\") {
      escaped = true;
    } else if (quote === '"') {
      if (char === quote) {
        quote = null;
      } else if (char === "`") {
        return true;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (";&|<>()`".includes(char)) {
      return true;
    }
  }
  return escaped || quote !== null;
}
function openSshExecutableEnd(command) {
  const match = /^[ \t]*(?:'([^']*)'|"((?:\\.|[^"\\])*)"|([^ \t'"]+))(?=[ \t]|$)/.exec(command);
  const executable = match?.[1] ?? match?.[2] ?? match?.[3] ?? "";
  if (!match || match[3]?.includes("\\") && !isWindowsAbsolutePathLike(executable) || !isMergeableOpenSshCommand(executable)) {
    return null;
  }
  return match[0].length;
}
function quoteBareWindowsPathWords(command) {
  return command.replace(
    /'[^']*'|"(?:\\.|[^"\\])*"|(?:\\.|[^ \t'"\\])+/g,
    (word, offset) => {
      const end = offset + word.length;
      const windowsPath = /(?:^|=|^-[A-Za-z])([A-Za-z]:\\|\\\\)/.exec(word);
      if (word.startsWith("'") || word.startsWith('"') || offset > 0 && !/[ \t]/.test(command[offset - 1]) || end < command.length && !/[ \t]/.test(command[end]) || !windowsPath) {
        return word;
      }
      const uncPrefixOffset = windowsPath[1] === "\\\\" ? windowsPath.index + windowsPath[0].length - 2 : -1;
      return quotePosixShell(
        word.replace(
          /\\([ \t'"\\;&|<>()`])/g,
          (match, escaped, offset2) => offset2 === uncPrefixOffset && word[offset2 + 2] !== "\\" ? match : escaped
        )
      );
    }
  );
}
function buildOpenSshBatchModeCommand(configuredCommand) {
  if (containsShellExpansionSyntax(configuredCommand) || containsShellControlSyntax(configuredCommand)) {
    return null;
  }
  const command = quoteBareWindowsPathWords(configuredCommand);
  const end = openSshExecutableEnd(command);
  if (end === null) {
    return null;
  }
  return `${command.slice(0, end)} -o BatchMode=yes${command.slice(end)}`;
}
function buildGitSshPolicyEnv(env, configuredCommand, configuredVariant) {
  if (env.GIT_SSH_COMMAND || env.GIT_SSH) {
    return { env, mode: "explicit-env" };
  }
  if (!configuredCommand) {
    return { env: { ...env, GIT_SSH_COMMAND: "ssh -o BatchMode=yes" }, mode: "fallback" };
  }
  const variant = (env.GIT_SSH_VARIANT ?? configuredVariant)?.toLowerCase();
  const batchModeCommand = !variant || variant === "ssh" || variant === "auto" ? buildOpenSshBatchModeCommand(configuredCommand) : null;
  if (!batchModeCommand) {
    return { env, mode: "configured-wrapper-passthrough" };
  }
  return {
    env: { ...env, GIT_SSH_COMMAND: batchModeCommand },
    mode: "configured-openssh"
  };
}

// src/main/git/command-runner/git-environment/git-ssh-policy-env.ts
var CORE_SSH_COMMAND_PROBE_TIMEOUT_MS = 2500;
var WINDOWS_CORE_SSH_COMMAND_PROBE_TIMEOUT_MS = 1e4;
async function buildNetworkSshPolicyEnv(options, args = []) {
  const promptEnv = promptGuardGitEnv(options.env);
  if (promptEnv.GIT_SSH_COMMAND || promptEnv.GIT_SSH) {
    return { env: promptEnv, mode: "explicit-env" };
  }
  const subcommandIndex = findGitSubcommandIndex(args);
  const probeArgs = [...args.slice(0, Math.max(0, subcommandIndex)), ...GIT_SSH_CONFIG_ARGS];
  const resolved3 = await resolveGitCommandAsync(probeArgs, options, true, true);
  const grant = await acquireGitAdmission({
    args: probeArgs,
    cwd: options.cwd,
    wslDistro: options.wslDistro,
    tier: options.admissionTier,
    signal: options.admissionSignal ?? options.signal
  });
  let reportTerminated = () => {
  };
  const terminated = new Promise((resolve8) => {
    reportTerminated = resolve8;
  });
  let configured = parseGitSshConfig("");
  try {
    const { stdout } = await execFileCapture(resolved3.binary, resolved3.args, {
      cwd: resolved3.cwd,
      ownedPosixGroup: process.platform !== "win32" && !resolved3.wsl,
      encoding: "utf-8",
      maxBuffer: DEFAULT_GIT_MAX_BUFFER,
      timeout: Math.min(
        options.timeout && options.timeout > 0 ? options.timeout : Infinity,
        process.platform === "win32" ? WINDOWS_CORE_SSH_COMMAND_PROBE_TIMEOUT_MS : CORE_SSH_COMMAND_PROBE_TIMEOUT_MS
      ),
      env: promptEnv,
      signal: options.signal,
      onChildTerminated: reportTerminated,
      // A read-only probe holds only admission, which a lost worker returns.
      workerLossEndsLifetime: true,
      boundOutputAfterExit: true
    });
    const payload = resolved3.captured?.readStdout(String(stdout)) ?? String(stdout);
    configured = parseGitSshConfig(payload);
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== 1) {
      throw error;
    }
  } finally {
    void terminated.then(grant.release);
  }
  const policy = buildGitSshPolicyEnv(promptEnv, configured.command, configured.variant);
  if (resolved3.wsl && policy.env.GIT_SSH_COMMAND && policy.env !== promptEnv) {
    addWslEnvKeys(policy.env, ["GIT_SSH_COMMAND"]);
  }
  return policy;
}

// src/main/git/command-runner/process-capture/captured-git-output.ts
function readCapturedGitString(stdout, resolved3) {
  const captured = resolved3.captured;
  if (!captured) {
    return stdout;
  }
  const beginIndex = stdout.lastIndexOf(captured.beginMarker);
  if (beginIndex === -1) {
    return stdout;
  }
  const payloadStart = beginIndex + captured.beginMarker.length;
  const endIndex = stdout.indexOf(captured.endMarker, payloadStart);
  return endIndex === -1 ? stdout.slice(payloadStart) : stdout.slice(payloadStart, endIndex);
}
function withCapturedErrorStdout(error, command) {
  if (command.captured && error && typeof error === "object" && "stdout" in error && typeof error.stdout === "string") {
    error.stdout = readCapturedGitString(error.stdout, command);
  }
  return error;
}

// src/main/git/command-runner/host-routing/missing-git-spawn-cwd.ts
var import_promises18 = require("node:fs/promises");

// src/main/git/command-runner/process-capture/exec-error.ts
function isMissingCommandBinaryError(err) {
  return Boolean(
    err && typeof err === "object" && "code" in err && err.code === "ENOENT" && "syscall" in err && typeof err.syscall === "string" && err.syscall.startsWith("spawn ")
  );
}

// src/main/git/command-runner/host-routing/missing-git-spawn-cwd.ts
var MAX_KNOWN_MISSING_CWDS = 256;
var knownMissingCwds = /* @__PURE__ */ new Set();
function recordableCwd({ cwd, wslDistro }) {
  const routesThroughWsl = process.platform === "win32" && Boolean(wslDistro);
  return cwd && !routesThroughWsl && !/^[\\/]{2}/.test(cwd) ? cwd : null;
}
function isCwdAbsent(cwd) {
  return (0, import_promises18.stat)(cwd).then(() => false, isDefinitiveAbsence);
}
async function confirmMissingCwd(error, cwd, signal) {
  if (!isMissingCommandBinaryError(error) || signal?.aborted) {
    return false;
  }
  if (knownMissingCwds.has(cwd)) {
    return true;
  }
  if (!await isCwdAbsent(cwd)) {
    return false;
  }
  if (knownMissingCwds.has(cwd)) {
    return true;
  }
  knownMissingCwds.add(cwd);
  if (knownMissingCwds.size > MAX_KNOWN_MISSING_CWDS) {
    knownMissingCwds.delete(knownMissingCwds.values().next().value ?? cwd);
  }
  console.warn("[git] repository folder missing; skipping Git there until it returns:", cwd);
  return true;
}
function repositoryFolderNotFound(cwd, spawnFailure) {
  return Object.assign(new Error(`Repository folder not found: ${cwd}`), spawnFailure);
}
function runUnlessGitCwdKnownMissing(options, run) {
  const cwd = recordableCwd(options);
  if (!cwd) {
    return run();
  }
  const runAndNote = () => run().catch(async (error) => {
    if (await confirmMissingCwd(error, cwd, options.signal)) {
      throw repositoryFolderNotFound(cwd, error);
    }
    throw error;
  });
  if (!knownMissingCwds.has(cwd)) {
    return runAndNote();
  }
  return waitForPromiseWithSignal(isCwdAbsent(cwd), options.signal).then((absent) => {
    if (!absent) {
      knownMissingCwds.delete(cwd);
      return runAndNote();
    }
    throw repositoryFolderNotFound(cwd, {
      code: "ENOENT",
      syscall: "spawn git",
      path: "git",
      stdout: "",
      stderr: ""
    });
  });
}

// src/main/git/source-control/resolve-git-dir.ts
var import_promises19 = require("node:fs/promises");
var path5 = __toESM(require("node:path"));
async function isValidGitDirectory(dirPath) {
  const headStat = await (0, import_promises19.stat)(path5.join(dirPath, "HEAD")).catch(() => null);
  if (!headStat?.isFile()) {
    return false;
  }
  const [objectsStat, commonDirStat, refsStat, reftableStat] = await Promise.all([
    (0, import_promises19.stat)(path5.join(dirPath, "objects")).catch(() => null),
    (0, import_promises19.stat)(path5.join(dirPath, "commondir")).catch(() => null),
    (0, import_promises19.stat)(path5.join(dirPath, "refs")).catch(() => null),
    (0, import_promises19.stat)(path5.join(dirPath, "reftable")).catch(() => null)
  ]);
  const hasObjects = Boolean(objectsStat?.isDirectory() || commonDirStat?.isFile());
  const hasRefs = Boolean(
    refsStat?.isDirectory() || reftableStat?.isDirectory() || commonDirStat?.isFile()
  );
  return hasObjects && hasRefs;
}
async function resolveGitDir(worktreePath, options = {}) {
  const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options) ?? worktreePath;
  const dotGitPath = path5.join(hostWorktreePath, ".git");
  try {
    const gitDir = parseGitdirMarkerPayload(await (0, import_promises19.readFile)(dotGitPath, "utf-8"));
    if (gitDir) {
      return resolveGitMetadataPath(hostWorktreePath, gitDir, options) ?? dotGitPath;
    }
  } catch {
  }
  return dotGitPath;
}

// src/main/git/command-runner/git-worktree-mutation-state.ts
var WORKTREE_NEUTRAL_SUBCOMMANDS = /* @__PURE__ */ new Set([
  "fetch",
  "push",
  "ls-remote",
  "merge-tree",
  "write-tree",
  "commit-tree",
  "update-ref"
]);
var pending3 = /* @__PURE__ */ new Set();
function trackGitWorktreeMutation(args, options) {
  if (options.privateIndexOnly || classifyGitCommand(args) === "read" || WORKTREE_NEUTRAL_SUBCOMMANDS.has(args[findGitSubcommandIndex(args)] ?? "")) {
    return () => {
    };
  }
  const command = resolveGitFetchHeadCommand(args, options.cwd);
  const entry = { path: command.cwd, gitDir: command.gitDir, wslDistro: options.wslDistro };
  pending3.add(entry);
  return () => pending3.delete(entry);
}

// src/shared/git/metadata/git-repository-path-key.ts
var import_node_path22 = require("node:path");
function gitRepositoryPathKey(value) {
  if (isWslUncPath(value)) {
    return foldWslUncPathCaseInsensitiveParts(import_node_path22.win32.normalize(value)) ?? value;
  }
  return /^[a-z]:[\\/]/i.test(value) || value.startsWith("\\\\") ? import_node_path22.win32.normalize(value).toLowerCase() : import_node_path22.posix.normalize(value);
}

// src/main/git/refs/git-ref-change-signal.ts
var listeners3 = /* @__PURE__ */ new Map();
function publishGitRefChange(commonDir) {
  commonDir = commonDir === null ? null : gitRepositoryPathKey(commonDir);
  const targets = commonDir === null ? [...listeners3.values()] : [listeners3.get(commonDir)];
  for (const subscribers of targets) {
    const callbacks = Array.from(subscribers ?? []);
    for (const listener of callbacks) {
      try {
        listener();
      } catch {
      }
    }
  }
}
function beginGitRefMutation(commonDir) {
  publishGitRefChange(commonDir);
  let ended = false;
  return () => {
    if (ended) {
      return;
    }
    ended = true;
    publishGitRefChange(commonDir);
  };
}

// src/main/git/command-runner/git-ref-mutation-state.ts
var CHECKPOINT_REFS_PREFIX = "refs/orca/checkpoints/";
function isOrcaCheckpointUpdateRef(flags, stdin) {
  if (flags.includes("--stdin")) {
    if (!stdin) {
      return false;
    }
    const separator = flags.includes("-z") ? "\0" : "\n";
    const records = stdin.split(separator).filter((record) => record.length > 0);
    if (records.length === 0) {
      return false;
    }
    return records.every((record) => {
      const ref = record.split(" ")[1] ?? "";
      return ref.startsWith(CHECKPOINT_REFS_PREFIX);
    });
  }
  const positional = flags.filter((flag) => !flag.startsWith("-"));
  return positional.length > 0 && positional[0].startsWith(CHECKPOINT_REFS_PREFIX);
}
function trackGitRefMutation(args, stdin) {
  if (classifyGitCommand(args) === "read") {
    return () => {
    };
  }
  const index = findGitSubcommandIndex(args);
  const command = args[index];
  const flags = args.slice(index + 1);
  if ([
    "ls-remote",
    "add",
    "update-index",
    "hash-object",
    "write-tree",
    "commit-tree",
    "read-tree"
  ].includes(command) || command === "update-ref" && isOrcaCheckpointUpdateRef(flags, stdin) || command === "restore" && flags.includes("--staged") || command === "apply" && flags.includes("--cached") || command === "merge-tree" && flags.includes("--write-tree")) {
    return () => {
    };
  }
  return beginGitRefMutation(null);
}

// src/main/git/command-runner/host-routing/git-runs-in.ts
function gitRunsIn(resolved3) {
  return resolved3.wsl ? `wsl:${resolved3.wsl.distro}` : "host";
}

// src/main/git/command-runner/git-exec-file.ts
async function gitExecFileAsyncUnlocked(args, options, terminationState) {
  return withGitSpan(
    { args, cwd: options.cwd, admissionTier: options.admissionTier },
    async (span) => {
      if (options.onStderr && options.terminationBarrier) {
        throw new Error("onStderr is not supported with terminationBarrier.");
      }
      if (options.allowTruncatedOutput && !options.terminationBarrier) {
        throw new Error("allowTruncatedOutput requires terminationBarrier.");
      }
      const checkoutRoutingReady = pendingWslDriveCheckoutGitRouting(args, options);
      if (checkoutRoutingReady) {
        await checkoutRoutingReady;
      }
      const readEnvironmentReady = pendingWslDirectGitReadEnvironment(args, options);
      if (readEnvironmentReady) {
        await readEnvironmentReady;
      }
      const commandClass = classifyGitCommand(args);
      const readOnly = commandClass === "read";
      const disableOptionalLocks = options.optionalLocksDisabled ?? readOnly;
      let effectiveOptions = disableOptionalLocks && (options.wslDistro || isWslUncPath(options.cwd)) ? { ...options, env: gitOptionalLocksDisabledEnv(options.env) } : options;
      const hostPathBeforeEnvReady = process.platform === "win32" ? process.env.Path ?? process.env.PATH : void 0;
      let resolved3 = await resolveGitCommandAsync(args, effectiveOptions, false, true);
      const environmentReady = prepareWindowsHostGitEnvironment(
        resolved3,
        effectiveOptions.env,
        options.signal
      );
      if (environmentReady) {
        const env = await environmentReady;
        const envChanged = env !== effectiveOptions.env;
        const hostPathChanged = process.platform === "win32" && (process.env.Path ?? process.env.PATH) !== hostPathBeforeEnvReady;
        if (envChanged) {
          effectiveOptions = { ...effectiveOptions, env };
        }
        if (envChanged || hostPathChanged) {
          resolved3 = await resolveGitCommandAsync(args, effectiveOptions, false, true);
        }
      }
      const isNetworkCommand = effectiveOptions.useConfiguredSshCommandForNetwork || commandClass === "network";
      const policy = isNetworkCommand ? await buildNetworkSshPolicyEnv(effectiveOptions, args).then(
        (networkPolicy) => disableOptionalLocks ? { ...networkPolicy, env: gitOptionalLocksDisabledEnv(networkPolicy.env) } : networkPolicy
      ) : effectiveOptions.env === void 0 ? {
        gitEnvRecipe: {
          nonInteractive: true,
          ...disableOptionalLocks ? { optionalLocksDisabled: true } : {}
        },
        mode: "default"
      } : {
        env: disableOptionalLocks ? gitOptionalLocksDisabledEnv(nonInteractiveGitEnv(effectiveOptions.env)) : nonInteractiveGitEnv(effectiveOptions.env),
        mode: "default"
      };
      options.timeoutForAttempt?.();
      const grant = options.admissionExempt ? { queueWaitMs: 0, release: () => {
      } } : await acquireGitAdmission({
        args,
        cwd: options.cwd,
        wslDistro: options.wslDistro,
        tier: options.admissionTier,
        admissionClass: options.admissionClass,
        signal: options.admissionSignal ?? options.signal
      });
      span?.setAttribute("git.queue_wait_ms", grant.queueWaitMs);
      span?.setAttribute("git.runs_in", gitRunsIn(resolved3));
      const commandTimeoutMs = gitCommandTimeoutMs(args, options.timeout, options.timeoutMsForTest);
      const holdsNoFence = readOnly || args[findGitSubcommandIndex(args)] === "ls-remote";
      let workerLost = false;
      const capture = (command) => {
        throwIfWslStopTripped();
        const timeoutMs = options.timeoutForAttempt?.() ?? commandTimeoutMs;
        options.observeGitRuntime?.(gitRunsIn(command).toLowerCase());
        let reportTerminated = () => {
        };
        terminationState.current = new Promise((resolve8) => {
          reportTerminated = resolve8;
        });
        options.observeChildTermination?.(terminationState.current, !readOnly);
        let reportTreeVerified;
        if (options.observeTreeTermination) {
          const tree = Promise.withResolvers();
          reportTreeVerified = tree.resolve;
          options.observeTreeTermination(tree.promise);
        }
        const captureOptions = {
          cwd: command.cwd,
          ownedPosixGroup: process.platform !== "win32" && !command.wsl,
          encoding: options.encoding ?? "utf-8",
          maxBuffer: options.maxBuffer,
          timeout: timeoutMs,
          stdin: options.stdin,
          ...policy.env !== void 0 ? { env: policy.env } : {},
          ...policy.gitEnvRecipe ? { gitEnvRecipe: policy.gitEnvRecipe } : {},
          signal: options.signal,
          terminationBarrier: options.terminationBarrier,
          admissionTier: options.admissionTier,
          spawnOnWorkerThread: options.spawnOnWorkerThread,
          ...options.canStart && { canStart: options.canStart },
          ...options.canDispatch && { canDispatch: options.canDispatch },
          onChildTerminated: reportTerminated,
          onWorkerLost: () => {
            workerLost = true;
            if (!holdsNoFence) {
              grant.release();
            }
          },
          workerLossEndsLifetime: holdsNoFence,
          boundOutputAfterExit: holdsNoFence,
          ...options.onStderr && { onStderr: options.onStderr },
          ...timeoutMs !== void 0 && !options.noTimeout && {
            createTimeoutError: () => new GitCommandTimeoutError(timeoutMs)
          }
        };
        const captured = options.terminationBarrier ? execFileCaptureToTermination(
          command.binary,
          command.args,
          {
            ...captureOptions,
            timeout: options.noTimeout ? null : timeoutMs,
            allowTruncatedOutput: options.allowTruncatedOutput,
            onTreeTerminationVerified: reportTreeVerified
          },
          command.termination
        ) : execFileCapture(command.binary, command.args, captureOptions);
        return captured.catch((error) => {
          throw withCapturedErrorStdout(annotateWslHostFailure(error, command), command);
        });
      };
      const runCapturedCommand = async () => {
        let result;
        try {
          result = await capture(resolved3);
        } catch (error) {
          if (directWslGitExitCode(error, resolved3) !== null && // A WSL service failure says nothing about the direct git environment.
          !isTransientWslFailure(error) && !isQuietGitControlFlowExit(error) && !(args[0] === "show-ref" && args[1] === "--exists" && isMissingShowRef(error)) && !options.signal?.aborted) {
            await terminationState.current;
            const wasMissing = invalidateMissingDirectWslGit(error, resolved3);
            if (options.canStart?.() === false || await options.beforeStart?.() === false) {
              throw createAbortError();
            }
            const fallback = await resolveGitCommandAsync(args, effectiveOptions, true, true);
            result = await capture(fallback);
            disableDirectWslGitAfterSuccessfulFallback(wasMissing, resolved3);
            const { stdout: stdout2, stderr: stderr2 } = result;
            return {
              stdout: readCapturedGitString(stdout2, fallback),
              stderr: stderr2
            };
          }
          if (options.useConfiguredSshCommandForNetwork && error && typeof error === "object") {
            Object.assign(error, { gitSshPolicyMode: policy.mode });
          }
          throw error;
        }
        const { stdout, stderr } = result;
        return {
          stdout: readCapturedGitString(stdout, resolved3),
          stderr
        };
      };
      try {
        options.observeQueueWait?.(grant.queueWaitMs);
        options.admissionSignal?.throwIfAborted();
        if (options.canStart?.() === false || await options.beforeStart?.() === false) {
          throw createAbortError();
        }
        return await runCapturedCommand();
      } catch (error) {
        if (workerLost) {
          throw error;
        }
        return await retryGitFetchRefRace(
          args,
          error,
          runCapturedCommand,
          () => terminationState.current,
          options.signal,
          // A replay after a lost worker would run on a permit already returned.
          () => !workerLost && options.canStart?.() !== false
        );
      } finally {
        releaseGitAdmissionAfter(terminationState.current, grant);
      }
    }
  );
}
function gitExecFileAsync(args, callerOptions) {
  const options = routeLocalGitOptions(callerOptions);
  try {
    assertWslBridgePathOnline(options.cwd);
  } catch (error) {
    return Promise.reject(error);
  }
  const releaseMutation = trackGitWorktreeMutation(args, options);
  const releaseRefMutation = trackGitRefMutation(args, options.stdin);
  const terminationState = { current: null };
  const command = resolveGitFetchHeadCommand(args, options.cwd);
  const result = runAdmittedWslGit(
    options,
    () => runUnlessGitCwdKnownMissing(
      options,
      () => command.needsLock ? runWithGitFetchHeadLock(
        command.cwd,
        options.admissionSignal ?? options.signal,
        () => gitExecFileAsyncUnlocked(args, options, terminationState),
        command.gitDir,
        process.platform === "win32" ? () => terminationState.current : void 0
      ) : gitExecFileAsyncUnlocked(args, options, terminationState)
    )
  );
  return result.finally(() => {
    if (terminationState.current) {
      void terminationState.current.then(releaseMutation);
      void terminationState.current.then(releaseRefMutation);
    } else {
      releaseMutation();
      releaseRefMutation();
    }
  });
}

// src/main/git/worktrees/catalog/worktree-list-from-records.ts
var import_promises21 = require("node:fs/promises");
var import_node_path25 = require("node:path");

// src/main/git/worktrees/sparse-checkout/worktree-sparse-state.ts
var import_promises20 = require("node:fs/promises");
var import_node_path23 = require("node:path");
async function isSparseCheckoutGitDir(gitDir) {
  try {
    const stats = await (0, import_promises20.stat)((0, import_node_path23.join)(gitDir, "info", "sparse-checkout"));
    if (!stats.isFile() || stats.size === 0) {
      return false;
    }
    return await readGitDirConfigFlag(gitDir, "core", "sparsecheckout") ?? false;
  } catch {
    return false;
  }
}
async function resolveGitCommonDir(gitDir) {
  try {
    const raw = (await (0, import_promises20.readFile)((0, import_node_path23.join)(gitDir, "commondir"), "utf-8")).trim();
    if (raw.length > 0) {
      return (0, import_node_path23.isAbsolute)(raw) ? raw : (0, import_node_path23.resolve)(gitDir, raw);
    }
  } catch {
  }
  return gitDir;
}
async function readGitDirConfigFlag(gitDir, section, key2) {
  const commonDir = await resolveGitCommonDir(gitDir);
  const sharedConfig = await readGitConfigText((0, import_node_path23.join)(commonDir, "config"));
  const sharedFlag = parseGitConfigFlag(sharedConfig, section, key2);
  if (parseGitConfigFlag(sharedConfig, "extensions", "worktreeconfig") !== true) {
    return sharedFlag;
  }
  const worktreeConfig = await readGitConfigText((0, import_node_path23.join)(gitDir, "config.worktree"));
  return parseGitConfigFlag(worktreeConfig, section, key2) ?? sharedFlag;
}
async function readGitConfigText(configPath) {
  try {
    return await (0, import_promises20.readFile)(configPath, "utf-8");
  } catch {
    return "";
  }
}
var GIT_CONFIG_SECTION_HEADER = /^\[\s*([A-Za-z0-9.-]+)(\s+"(?:[^"\\]|\\.)*")?\s*\]/;
var GIT_CONFIG_ASSIGNMENT = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/;
function parseGitConfigFlag(configContent, section, key2) {
  let inSection = false;
  let value;
  for (const rawLine of configContent.split("\n")) {
    let rest = rawLine.trim();
    if (!inSection && !rest.startsWith("[")) {
      continue;
    }
    if (rest.includes("#") || rest.includes(";")) {
      rest = stripGitConfigComment(rest).trimEnd();
    }
    for (let header = rest.match(GIT_CONFIG_SECTION_HEADER); header; header = rest.match(GIT_CONFIG_SECTION_HEADER)) {
      inSection = header[1].toLowerCase() === section && header[2] === void 0;
      rest = rest.slice(header[0].length).trim();
    }
    if (!inSection || rest.length === 0) {
      continue;
    }
    const assignment = rest.match(GIT_CONFIG_ASSIGNMENT);
    if (!assignment || assignment[1].toLowerCase() !== key2) {
      continue;
    }
    value = parseGitConfigBoolean(assignment[2]);
  }
  return value;
}
function stripGitConfigComment(line) {
  let inQuotes = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"' && line[index - 1] !== "\\") {
      inQuotes = !inQuotes;
    } else if ((char === "#" || char === ";") && !inQuotes) {
      return line.slice(0, index);
    }
  }
  return line;
}
function parseGitConfigBoolean(raw) {
  if (raw === void 0) {
    return true;
  }
  const value = raw.trim().replace(/^"(.*)"$/, "$1").toLowerCase();
  return value === "true" || value === "yes" || value === "on" || value === "1";
}

// src/main/wsl/discovery/wsl-distro-registration-check.ts
var SHARED_READ_TTL_MS = 15e3;
var shared2 = null;
function readWslDistroRegistrationsShared(now = Date.now, read2 = readWslDistroRegistrations, maxAgeMs = SHARED_READ_TTL_MS, { retryFailed = false } = {}) {
  const age = shared2 ? now() - shared2.at : Number.POSITIVE_INFINITY;
  const failedTooLong = retryFailed && shared2?.failed === true && age >= SHARED_READ_TTL_MS;
  if (shared2 && age < maxAgeMs && !failedTooLong) {
    return shared2.registrations;
  }
  const entry = {
    at: now(),
    registrations: read2().catch(() => null).then((registrations) => {
      entry.failed = registrations === null;
      return registrations;
    }),
    failed: false
  };
  shared2 = entry;
  return entry.registrations;
}
async function isWslDistroKnownUnregistered(distro, read2 = readWslDistroRegistrationsShared) {
  const registrations = await read2().catch(() => null);
  if (!registrations || registrations.length === 0) {
    return false;
  }
  const key2 = distro.trim().toLowerCase();
  return !registrations.some((entry) => entry.distro.trim().toLowerCase() === key2);
}

// src/main/wsl/filesystem/drive-letter-kinds.ts
var import_process_host18 = __toESM(require_run_process());
var import_windows_system_binary12 = __toESM(require_windows_system_binary());

// src/shared/secure-storage/windows-security-addon.ts
var import_node_module4 = require("node:module");
var import_node_path24 = require("node:path");
var import_node_url2 = require("node:url");
var compiledExecutable = isBunCompiledExecutable();
var nativeLookupDirectory = compiledExecutable ? installSiblingDir((0, import_node_path24.dirname)(process.execPath)) : (0, import_node_path24.basename)(__dirname) === "secure-storage" && ((0, import_node_path24.basename)(__filename) === "windows-security-addon.ts" || (0, import_node_path24.basename)(__filename) === "windows-security-addon.js") ? (0, import_node_path24.join)(__dirname, "..") : __dirname;
var requireFromHere = (0, import_node_module4.createRequire)(
  compiledExecutable ? (0, import_node_path24.join)(nativeLookupDirectory, "package.json") : nativeLookupDirectory === __dirname ? __filename : new URL(`../${(0, import_node_path24.basename)(__filename)}`, (0, import_node_url2.pathToFileURL)(__filename))
);

// src/main/wsl/filesystem/drive-letter-kinds.ts
var MAX_BACKOFF_MS = 30 * 6e4;
var TIMEOUT_MS = 5e3;
var defaultDeps = {
  run: async (script) => {
    const result = await (0, import_process_host18.runProcess)({
      program: (0, import_windows_system_binary12.windowsPowerShellPath)(),
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
      timeoutMs: TIMEOUT_MS,
      maxOutputBytes: 64 * 1024
    });
    return result.timedOut || result.code !== 0 ? null : result.stdout;
  },
  now: Date.now
};

// src/main/wsl/filesystem/wsl-mapped-drive-verification.ts
var REVERIFY_MAX_AGE_MS = 5 * 6e4;
function noWslForMappedDrives() {
  return !mayHaveWsl(peekWslInstallation());
}
function mayHaveWsl(installation2) {
  return installation2 === "present" || installation2 !== "absent" && !wslServiceRegistryReadable();
}

// src/main/git/worktrees/catalog/worktree-stopped-distro.ts
var REGISTRATIONS_MAX_AGE_MS = 6e4;
async function mayStartStoppedDistro() {
  if (noWslForMappedDrives()) {
    return false;
  }
  const registrations = await readRegistrations();
  if (!registrations) {
    return true;
  }
  for (const { distro } of registrations) {
    if (await blockedWslDistroForPath(`\\\\wsl.localhost\\${distro}\\`)) {
      return true;
    }
  }
  return false;
}
function readRegistrations() {
  return readWslDistroRegistrationsShared(void 0, void 0, REGISTRATIONS_MAX_AGE_MS, {
    retryFailed: true
  });
}
async function isOnUnclassifiedDrive(path6) {
  const letter = process.platform === "win32" ? wslMappedDriveLetterForCheck(path6) : null;
  if (!letter || wslDistroForPath(path6) || noWslForMappedDrives()) {
    return false;
  }
  await reverifyWslMappedDriveFromGate(path6);
  const known = wslMappedDriveLastKnownShare(letter);
  return !wslDistroForPath(path6) && (!known || known.lookup === "failed");
}
async function distroKeptStopped(path6) {
  if (await isOnUnclassifiedDrive(path6)) {
    return await mayStartStoppedDistro() || null;
  }
  const blocked = await blockedWslDistroForPath(path6);
  if (!blocked || blocked.state === "offline") {
    return blocked?.distro ?? null;
  }
  const unregistered = await isWslDistroKnownUnregistered(blocked.distro, readRegistrations);
  return unregistered ? null : blocked.distro;
}

// src/main/git/worktrees/catalog/worktree-list-from-records.ts
var RECORD_READ_CONCURRENCY = 8;
var MISSING_CHECKOUT_REASON = "gitdir file points to non-existent location";
var REFTABLE_HEAD_STUB = "refs/heads/.invalid";
var WorktreeRecordsUnreadableError = class extends Error {
  constructor(repoPath, options) {
    super(`Could not read the Git worktree records of ${repoPath}.`, options);
    this.name = "WorktreeRecordsUnreadableError";
  }
};
var prunablePathsByRepo = /* @__PURE__ */ new Map();
function rememberListedPrunableWorktrees(repoPath, listed) {
  const paths = listed.flatMap((worktree) => worktree.prunable ? [worktree.path] : []);
  if (paths.length > 0) {
    prunablePathsByRepo.set(repoPath, new Set(paths));
  } else {
    prunablePathsByRepo.delete(repoPath);
  }
}
async function listWorktreesFromRecordsWhileDistroStopped(repoPath, options) {
  if (options.wslDistro || wslGitDistroForPath(repoPath)) {
    return null;
  }
  const directories = await readRecordDirectories(repoPath, options);
  const main = directories?.find((entry) => entry.isMain);
  const linked = directories && await readLinkedRecords(directories);
  if (!main || !linked?.some((record) => record.blockedIn)) {
    return null;
  }
  const listOptions = { ...options, timeout: options.timeout ?? WORKTREE_LIST_TIMEOUT_MS };
  const names = ["main-worktree", ...linked.map((record) => `worktrees/${recordId(record)}`)];
  const commits = await readHeadCommits(repoPath, names, listOptions);
  const recorded = await mapWithConcurrencyUntilFailure(
    [main, ...linked],
    RECORD_READ_CONCURRENCY,
    (entry, index) => readRecordedHead(repoPath, entry.gitDir, names[index], commits[index], listOptions)
  );
  const noCommit = "0".repeat(recorded.find(({ head }) => head)?.head?.length ?? 40);
  const heads = recorded.map(({ head = noCommit, branch }) => ({ head, branch }));
  const knownPrunable = prunablePathsByRepo.get(repoPath);
  const rows = await mapWithConcurrencyUntilFailure(
    linked,
    RECORD_READ_CONCURRENCY,
    (record, index) => readLinkedRow(record, heads[index + 1], knownPrunable, listOptions)
  );
  options.signal?.throwIfAborted();
  return [await readMainRow(repoPath, main, heads[0], linked, listOptions), ...rows];
}
async function readRecordDirectories(repoPath, options) {
  try {
    return await readWorktreeAdminDirectories(repoPath, options);
  } catch {
    options.signal?.throwIfAborted();
    if (!await mayStartStoppedDistro()) {
      return null;
    }
  }
  const { stdout } = await gitExecFileAsync(
    ["rev-parse", "--git-common-dir"],
    gitExecOptions(repoPath, options)
  );
  try {
    return await readWorktreeAdminDirectories(
      (0, import_node_path25.resolve)(repoPath, stdout.replace(/\r?\n$/, "")),
      options
    );
  } catch (error) {
    options.signal?.throwIfAborted();
    throw new WorktreeRecordsUnreadableError(repoPath, { cause: error });
  }
}
function recordId(record) {
  return record.gitDir.split(/[\\/]/).at(-1) ?? "";
}
async function readLinkedRecords(directories) {
  const records = [];
  for (const { backlink, gitDir, worktreePath } of directories) {
    if (!backlink || !worktreePath) {
      continue;
    }
    const path6 = /^(?:[\\/]|[A-Za-z]:)/.test(backlink) ? backlink.replace(/\/\.git$/, "") : worktreePath.replaceAll("\\", "/");
    const blockedIn = await distroKeptStopped(path6);
    records.push({ path: path6, gitDir, ...blockedIn ? { blockedIn } : {} });
  }
  const order = (record) => record.path.toLowerCase();
  return records.sort((a, b) => order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0);
}
async function readHeadCommits(repoPath, names, options) {
  const { stdout } = await gitExecFileAsync(["cat-file", "--batch-check=%(objectname)"], {
    ...gitExecOptions(repoPath, options),
    stdin: `${names.map((name) => `${name}/HEAD`).join("\n")}
`
  });
  const lines = stdout.split(/\r?\n/);
  if (lines.length !== names.length + 1) {
    throw new Error(`Git answered ${lines.length - 1} of ${names.length} worktree heads.`);
  }
  return lines.slice(0, -1).map((line) => isObjectId(line) ? line : void 0);
}
function isObjectId(value) {
  return /^[0-9a-f]{40,64}$/.test(value);
}
async function readRecordedHead(repoPath, gitDir, name, commit, options) {
  const text = (await readGitAdminFile((0, import_node_path25.join)(gitDir, "HEAD"), options.signal))?.trim() ?? "";
  if (!text.startsWith("ref:")) {
    return { head: isObjectId(text) ? text : commit, branch: "" };
  }
  const named = text.slice("ref:".length).trim();
  const ref = named === REFTABLE_HEAD_STUB ? await readReftableHeadRef(repoPath, name, options) : named;
  return { head: commit, branch: ref.startsWith("refs/heads/") ? ref : "" };
}
async function readReftableHeadRef(repoPath, name, options) {
  try {
    const { stdout } = await gitExecFileAsync(
      ["symbolic-ref", "--quiet", `${name}/HEAD`],
      gitExecOptions(repoPath, options)
    );
    return stdout.trim();
  } catch (error) {
    if (getErrorCode(error) === "1") {
      return "";
    }
    throw error;
  }
}
async function readLinkedRow(record, { head, branch }, knownPrunable, options) {
  const [lockReason, isSparse] = await Promise.all([
    readGitAdminFile((0, import_node_path25.join)(record.gitDir, "locked"), options.signal),
    record.blockedIn ? isSparseCheckoutGitDir(record.gitDir) : false
  ]);
  const locked = lockReason !== null;
  const prunable = !locked && (record.blockedIn ? knownPrunable?.has(record.path) === true : await isCheckoutMissing(record.path));
  return {
    path: record.path,
    head,
    branch,
    isBare: false,
    ...isSparse ? { isSparse } : {},
    ...locked ? { locked } : {},
    ...lockReason?.trim() ? { lockReason: lockReason.trim() } : {},
    ...prunable ? { prunable, prunableReason: MISSING_CHECKOUT_REASON } : {},
    ...record.blockedIn ? { uncheckedInWslDistro: record.blockedIn } : {},
    isMainWorktree: false
  };
}
async function isCheckoutMissing(worktreePath) {
  try {
    await (0, import_promises21.lstat)(`${worktreePath}/.git`);
    return false;
  } catch (error) {
    return isDefinitiveAbsence(error);
  }
}
async function readMainRow(repoPath, main, { head, branch }, linked, options) {
  const isBare = await readGitDirConfigFlag(main.gitDir, "core", "bare") === true;
  const spelled = branch && !isBare ? await readCheckoutPathOfBranch(repoPath, branch, options) : "";
  const path6 = spelled && !linked.some((record) => record.path === spelled) ? spelled : main.gitDir.replaceAll("\\", "/").replace(/\/\.git$/, "");
  return {
    path: path6,
    head: isBare ? "" : head,
    branch: isBare ? "" : branch,
    isBare,
    isMainWorktree: true
  };
}
async function readCheckoutPathOfBranch(repoPath, branch, options) {
  const { stdout } = await gitExecFileAsync(
    ["for-each-ref", "--format=%(worktreepath)", branch],
    gitExecOptions(repoPath, options)
  );
  return stdout.replace(/\r?\n$/, "");
}

// src/main/git/worktrees/catalog/worktree-list-reader.ts
function parseRepoLocation(repoPath, output) {
  const lines = output.split("\n").map((line) => line.endsWith("\r") ? line.slice(0, -1) : line).filter((line) => line.length > 0 && !line.startsWith("-"));
  if (lines.length < 3) {
    return void 0;
  }
  const [topLevel, commonDir, gitDir] = lines.slice(-3);
  return {
    topLevel: resolveRevParsePath(repoPath, topLevel),
    commonDir: resolveRevParsePath(repoPath, commonDir),
    gitDir: resolveRevParsePath(repoPath, gitDir)
  };
}
async function readRepoLocation(repoPath, resolveBasePath, options = {}) {
  try {
    return await withLocalGitCapabilityCacheForExecution(
      { cwd: repoPath, wslDistro: options.wslDistro, signal: options.signal },
      (capabilities) => capabilities.runWithFallback(
        "rev-parse-path-format",
        async () => {
          const { stdout } = await gitExecFileAsync(
            [
              "rev-parse",
              "--path-format=absolute",
              "--show-toplevel",
              "--git-common-dir",
              "--git-dir"
            ],
            gitExecOptions(repoPath, options)
          );
          if (hasUnsupportedRevParsePathFormatEcho(stdout)) {
            capabilities.rememberUnsupported("rev-parse-path-format");
          }
          return parseRepoLocation(resolveBasePath, stdout);
        },
        async () => {
          const { stdout } = await gitExecFileAsync(
            ["rev-parse", "--show-toplevel", "--git-common-dir", "--git-dir"],
            gitExecOptions(repoPath, options)
          );
          return parseRepoLocation(resolveBasePath, stdout);
        },
        isUnsupportedRevParsePathFormatError
      )
    );
  } catch {
    return void 0;
  }
}
async function normalizeMainWorktreePath(repoPath, worktrees, options = {}) {
  const mainIndex = worktrees.findIndex((worktree) => worktree.isMainWorktree);
  const mainWorktree = worktrees[mainIndex];
  const comparablePath = toWslExecutionSpace(repoPath);
  if (!mainWorktree || areWorktreePathsEqual(mainWorktree.path, comparablePath)) {
    return worktrees;
  }
  const location = await readRepoLocation(repoPath, comparablePath, options);
  if (!location) {
    return worktrees;
  }
  const matchesCommonDir = areWorktreePathsEqual(mainWorktree.path, location.commonDir) || areWorktreePathsEqual(resolveRuntimePath(mainWorktree.path, ".git"), location.commonDir);
  if (!matchesCommonDir || areWorktreePathsEqual(mainWorktree.path, location.topLevel)) {
    return worktrees;
  }
  if (!areWorktreePathsEqual(location.gitDir, location.commonDir)) {
    return worktrees;
  }
  const normalized = [...worktrees];
  normalized[mainIndex] = { ...mainWorktree, path: location.topLevel };
  return normalized;
}
async function readWorktreeListOutput(args, options) {
  try {
    return (await gitExecFileAsync(args, options)).stdout;
  } catch (error) {
    if (!isIncompleteChildOutput(error) || options.signal?.aborted) {
      throw error;
    }
    return (await gitExecFileAsync(args, options)).stdout;
  }
}
async function readWorktreeList(repoPath, options = {}) {
  const execOptions = {
    cwd: repoPath,
    ...options,
    timeout: options.timeout ?? WORKTREE_LIST_TIMEOUT_MS
  };
  return withLocalGitCapabilityCacheForExecution(
    { cwd: repoPath, wslDistro: options.wslDistro, signal: options.signal },
    (capabilities) => capabilities.runWithFallback(
      "worktree-list-z",
      async () => {
        const stdout = await readWorktreeListOutput(
          ["worktree", "list", "--porcelain", "-z"],
          execOptions
        );
        return normalizeMainWorktreePath(
          repoPath,
          parseWorktreeList(stdout, { nulDelimited: true }),
          options
        );
      },
      async () => {
        const stdout = await readWorktreeListOutput(
          ["worktree", "list", "--porcelain"],
          execOptions
        );
        const normalized = await normalizeMainWorktreePath(
          repoPath,
          parseWorktreeList(stdout),
          options
        );
        return annotatePrunableByExistence(
          await annotateWorktreeLocksFromAdmin(repoPath, normalized, {
            ...options,
            beforeTouch: throwIfWslStopTripped
          }),
          repoPath,
          options
        );
      },
      isUnsupportedWorktreeListZError
    )
  );
}
async function readTranslatedWorktreeGraph(repoPath, options = {}) {
  const recorded = options.keepDistrosStopped && process.platform === "win32" ? await listWorktreesFromRecordsWhileDistroStopped(repoPath, options) : null;
  if (recorded) {
    return normalizeMainWorktreePath(repoPath, recorded, options);
  }
  const listed = await readWorktreeList(repoPath, options);
  rememberListedPrunableWorktrees(repoPath, listed);
  return listed.map((worktree) => {
    const translatedPath = translateWorktreePath(worktree.path, repoPath, options);
    return translatedPath === worktree.path ? worktree : { ...worktree, path: translatedPath };
  });
}

// src/shared/concurrency/priority-semaphore.ts
var PrioritySemaphore = class {
  available;
  buckets = /* @__PURE__ */ new Map();
  dynamic = /* @__PURE__ */ new Set();
  sequence = 0;
  queued = 0;
  constructor(concurrency) {
    this.available = concurrency;
  }
  get pendingCount() {
    return this.queued;
  }
  acquire(priority, signal) {
    if (signal?.aborted) {
      return Promise.reject(signal.reason);
    }
    if (this.available > 0) {
      this.available--;
      return Promise.resolve(this.permit());
    }
    return new Promise((resolve8, reject) => {
      const waiter = { priority, sequence: this.sequence++, resolve: resolve8, signal };
      if (typeof priority === "number") {
        let bucket = this.buckets.get(priority);
        if (!bucket) {
          bucket = {};
          this.buckets.set(priority, bucket);
        }
        waiter.previous = bucket.last;
        if (bucket.last) {
          bucket.last.next = waiter;
        } else {
          bucket.first = waiter;
        }
        bucket.last = waiter;
      } else {
        this.dynamic.add(waiter);
      }
      this.queued++;
      if (signal) {
        waiter.onAbort = () => {
          this.remove(waiter);
          reject(signal.reason);
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
    });
  }
  permit() {
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.release();
      }
    };
  }
  remove(waiter) {
    if (typeof waiter.priority === "number") {
      const bucket = this.buckets.get(waiter.priority);
      if (bucket) {
        if (waiter.previous) {
          waiter.previous.next = waiter.next;
        } else {
          bucket.first = waiter.next;
        }
        if (waiter.next) {
          waiter.next.previous = waiter.previous;
        } else {
          bucket.last = waiter.previous;
        }
        if (!bucket.first) {
          this.buckets.delete(waiter.priority);
        }
      }
    } else {
      this.dynamic.delete(waiter);
    }
    waiter.previous = waiter.next = void 0;
    if (waiter.signal && waiter.onAbort) {
      waiter.signal.removeEventListener("abort", waiter.onAbort);
    }
    this.queued--;
  }
  release() {
    let best;
    let bestRank = Infinity;
    const consider = (waiter, rank) => {
      if (!best || rank < bestRank || rank === bestRank && waiter.sequence < best.sequence) {
        best = waiter;
        bestRank = rank;
      }
    };
    for (const [priority, bucket] of this.buckets) {
      if (bucket.first) {
        consider(bucket.first, priority);
      }
    }
    for (const waiter of this.dynamic) {
      if (typeof waiter.priority === "function") {
        consider(waiter, waiter.priority());
      }
    }
    if (!best) {
      this.available++;
      return;
    }
    this.remove(best);
    best.resolve(this.permit());
  }
};

// src/main/lib/worktree-background-fs-semaphore.ts
var BACKGROUND_WORKTREE_FS_CONCURRENCY = 2;
var backgroundWorktreeFsSemaphore = new PrioritySemaphore(BACKGROUND_WORKTREE_FS_CONCURRENCY);

// src/main/git/worktrees/sparse-checkout/worktree-sparse-checkout-cache.ts
var SPARSE_CHECKOUT_CACHE_RECONCILE_INTERVAL_MS = 5 * 6e4;

// src/main/workspaces/removal/worktree-removal-safety.ts
var import_promises22 = require("node:fs/promises");

// src/shared/worktree/removal/nested-removal.ts
var NESTED_WORKTREE_REMOVAL_PREFIX = "Refusing to delete worktree because it contains another registered worktree:";

// src/main/workspaces/catalog/worktree-owner-path-equivalence.ts
var import_node_path26 = require("node:path");
function areResolvedPathsEqual(leftPath, rightPath, pathOps) {
  const left = pathOps.normalize(pathOps.resolve(leftPath));
  const right = pathOps.normalize(pathOps.resolve(rightPath));
  return pathOps === import_node_path26.win32 ? left.toLowerCase() === right.toLowerCase() : left === right;
}
async function readOwnerCanonicalPath(path6, pathOps, access3) {
  try {
    const resolved3 = await access3.realPath(path6);
    if (typeof resolved3 !== "string" || !pathOps.isAbsolute(resolved3) || resolved3.includes("\0")) {
      throw new Error("Invalid owning-host canonical path");
    }
    return resolved3;
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null;
    }
    throw error;
  }
}
async function canonicalOwnerPathsEqual(left, right, pathOps, access3) {
  const [a, b] = await Promise.all([
    readOwnerCanonicalPath(left, pathOps, access3),
    readOwnerCanonicalPath(right, pathOps, access3)
  ]);
  return a !== null && b !== null && areResolvedPathsEqual(a, b, pathOps);
}
async function isDirectWorktreeAdmin(admin, worktrees, pathOps, access3) {
  const parent = pathOps.dirname(admin);
  if (areResolvedPathsEqual(admin, parent, pathOps) || areResolvedPathsEqual(admin, worktrees, pathOps)) {
    return false;
  }
  if (areResolvedPathsEqual(parent, worktrees, pathOps)) {
    return true;
  }
  const [actual, expected] = await Promise.all([
    readOwnerCanonicalPath(parent, pathOps, access3),
    readOwnerCanonicalPath(worktrees, pathOps, access3)
  ]);
  if (actual !== null || expected !== null) {
    return actual !== null && expected !== null && areResolvedPathsEqual(actual, expected, pathOps);
  }
  const name = pathOps.basename(parent);
  if ((pathOps === import_node_path26.win32 ? name.toLowerCase() : name) !== "worktrees") {
    return false;
  }
  return canonicalOwnerPathsEqual(
    pathOps.dirname(parent),
    pathOps.dirname(worktrees),
    pathOps,
    access3
  );
}

// src/main/workspaces/removal/worktree-orphan-gitdir-proof.ts
async function gitFileProvesOrphanedWorktreeDirectory(args) {
  try {
    const gitEntry = await args.access.statPath(args.gitFilePath);
    if (!isGitFileStat(gitEntry)) {
      return false;
    }
    const gitFileContents = readFileResultToText(await args.access.readPath(args.gitFilePath));
    return gitFileContents ? await gitFilePointsAtRepoWorktree(
      gitFileContents,
      args.worktreePath,
      args.repoPath,
      args.pathOps,
      args.access
    ) : false;
  } catch {
    return false;
  }
}
function isGitFileStat(stat15) {
  const fileStat = stat15 && typeof stat15 === "object" ? stat15 : null;
  return !!fileStat && (fileStat.isFile?.() === true || fileStat.type === "file");
}
function readFileResultToText(result) {
  if (typeof result === "string") {
    return result;
  }
  if (Buffer.isBuffer(result)) {
    return result.toString("utf8");
  }
  if (result instanceof Uint8Array) {
    return Buffer.from(result).toString("utf8");
  }
  if (!result || typeof result !== "object") {
    return null;
  }
  const remoteRead = result;
  if (remoteRead.isBinary === true || typeof remoteRead.content !== "string") {
    return null;
  }
  return remoteRead.content;
}
function resolveGitdirPath(gitdirPath, basePath, pathOps) {
  return pathOps.isAbsolute(gitdirPath) ? pathOps.resolve(gitdirPath) : pathOps.resolve(basePath, gitdirPath);
}
async function readProvenRepoWorktreesPath(repoPath, pathOps, access3) {
  let ownerRoot = repoPath;
  let owner = await readOwningGitLayout(ownerRoot, pathOps, access3);
  if (!owner.common && !owner.dotGitSeen) {
    if (!isDirectoryStat(await access3.layoutStatPath(repoPath))) {
      return null;
    }
    ownerRoot = await access3.realPath(repoPath);
  }
  while (!owner.common) {
    const parent = pathOps.dirname(ownerRoot);
    if (owner.dotGitSeen || parent === ownerRoot) {
      return null;
    }
    ownerRoot = parent;
    owner = await readOwningGitLayout(ownerRoot, pathOps, access3);
  }
  const worktrees = pathOps.join(owner.common, "worktrees");
  if (owner.owningGitDir && await isDirectWorktreeAdmin(owner.owningGitDir, worktrees, pathOps, access3) && !await repoGitdirIsLinkedWorktreeAdminEntry(owner.owningGitDir, ownerRoot, pathOps, access3)) {
    return null;
  }
  return worktrees;
}
function isDirectoryStat(entry) {
  if (!entry || typeof entry !== "object") {
    return false;
  }
  return "isDirectory" in entry && typeof entry.isDirectory === "function" && entry.isDirectory() === true || "type" in entry && entry.type === "directory";
}
async function readOwningGitLayout(root, pathOps, access3) {
  let owningGitDir = null;
  let dotGitSeen = false;
  const common = await resolveGitCommonDirectory(
    root,
    {},
    {
      // Only `<root>/.git` is ever statted here.
      statPath: async (file) => {
        const entry = await access3.layoutStatPath(file);
        dotGitSeen = true;
        return {
          isFile: () => isGitFileStat(entry),
          isDirectory: () => isDirectoryStat(entry)
        };
      },
      readPath: async (file) => {
        try {
          const text = readFileResultToText(await access3.readPath(file));
          if (text === null) {
            throw new Error("Cannot read Git metadata");
          }
          return text;
        } catch (error) {
          if (isDefinitiveAbsence(error)) {
            return null;
          }
          throw error;
        }
      },
      join: pathOps.join,
      resolvePath: (base, pointer) => resolveGitdirPath(pointer, base, pathOps),
      parseMarker: (contents) => {
        const marker = parseGitdirPath(contents);
        owningGitDir = marker ? resolveGitdirPath(marker, root, pathOps) : null;
        return marker;
      },
      isMissing: isDefinitiveAbsence
    }
  );
  return { common, owningGitDir, dotGitSeen };
}
async function repoGitdirIsLinkedWorktreeAdminEntry(resolvedRepoGitdirPath, repoPath, pathOps, access3) {
  const adminGitdirPath = pathOps.join(resolvedRepoGitdirPath, "gitdir");
  try {
    const adminGitdirContents = readFileResultToText(await access3.readPath(adminGitdirPath));
    const repoGitPath = adminGitdirContents ? parseFirstLinePath(adminGitdirContents) : null;
    if (!repoGitPath) {
      return false;
    }
    const resolvedRepoGitPath = resolveGitdirPath(repoGitPath, resolvedRepoGitdirPath, pathOps);
    const resolvedExpectedGitPath = pathOps.resolve(repoPath, ".git");
    return areResolvedPathsEqual(resolvedRepoGitPath, resolvedExpectedGitPath, pathOps) || await canonicalOwnerPathsEqual(
      resolvedRepoGitPath,
      resolvedExpectedGitPath,
      pathOps,
      access3
    );
  } catch {
    return false;
  }
}
async function gitFilePointsAtRepoWorktree(contents, worktreePath, repoPath, pathOps, access3) {
  const gitdirPath = parseGitdirPath(contents);
  if (!gitdirPath) {
    return false;
  }
  const resolvedGitdirPath = resolveGitdirPath(gitdirPath, worktreePath, pathOps);
  const repoWorktreesPath = await readProvenRepoWorktreesPath(repoPath, pathOps, access3);
  if (!repoWorktreesPath || !await isDirectWorktreeAdmin(resolvedGitdirPath, repoWorktreesPath, pathOps, access3)) {
    return false;
  }
  return adminGitdirPointsAtCandidate(
    resolvedGitdirPath,
    worktreePath,
    pathOps,
    access3.statPath,
    access3.readPath
  );
}
async function adminGitdirPointsAtCandidate(resolvedGitdirPath, worktreePath, pathOps, statPath, readPath) {
  const adminGitdirPath = pathOps.join(resolvedGitdirPath, "gitdir");
  try {
    const adminGitdirContents = readFileResultToText(await readPath(adminGitdirPath));
    const candidateGitPath = adminGitdirContents ? parseFirstLinePath(adminGitdirContents) : null;
    if (!candidateGitPath) {
      return false;
    }
    const resolvedCandidateGitPath = resolveGitdirPath(
      candidateGitPath,
      resolvedGitdirPath,
      pathOps
    );
    const resolvedExpectedGitPath = pathOps.resolve(worktreePath, ".git");
    return areResolvedPathsEqual(resolvedCandidateGitPath, resolvedExpectedGitPath, pathOps);
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      return false;
    }
    try {
      await statPath(resolvedGitdirPath);
      return false;
    } catch (statError) {
      return isDefinitiveAbsence(statError);
    }
  }
}
function parseGitdirPath(contents) {
  const dir = parseGitdirMarkerPayload(contents.split("\n", 1)[0].trimStart());
  return dir && dir === dir.trim() && !dir.includes("\0") && !/[\r\u2028\u2029]/.test(dir) ? dir : null;
}
function parseFirstLinePath(contents) {
  const firstLine = contents.split(/\r?\n/, 1)[0]?.trim();
  return firstLine || null;
}

// src/main/workspaces/removal/worktree-removal-safety.ts
var ORPHANED_WORKTREE_DIRECTORY_MESSAGE = "Worktree is no longer registered with Git but its directory remains.";
function isDangerousWorktreeRemovalPath(worktreePath, repoPath, home) {
  if (!worktreePath.trim()) {
    return true;
  }
  if (areWorktreePathsEqual(worktreePath, repoPath)) {
    return true;
  }
  const pathOps = getPathOps(worktreePath, repoPath);
  const resolvedWorktreePath = pathOps.resolve(worktreePath);
  const rootPath = pathOps.parse(resolvedWorktreePath).root;
  if (resolvedWorktreePath === rootPath) {
    return true;
  }
  const resolvedRepoPath = pathOps.resolve(repoPath);
  if (containsPath(resolvedWorktreePath, resolvedRepoPath, pathOps)) {
    return true;
  }
  return isHomeDirectoryRemovalPath(worktreePath, pathOps, home);
}
function findRegisteredDeletableWorktree(repoPath, requestedWorktreePath, worktrees, home) {
  const worktree = worktrees.find((item) => areWorktreePathsEqual(item.path, requestedWorktreePath));
  if (!worktree) {
    return null;
  }
  if (!isRemovalHomeAuthorityResolved(home) || worktree.isMainWorktree || isDangerousWorktreeRemovalPath(worktree.path, repoPath, home)) {
    throw new Error(`Refusing to delete protected worktree path: ${worktree.path}`);
  }
  assertWorktreeDoesNotContainRegisteredWorktree(worktree.path, worktrees);
  return worktree;
}
function assertWorktreeDoesNotContainRegisteredWorktree(worktreePath, worktrees) {
  const nestedWorktree = worktrees.find((item) => {
    if (areWorktreePathsEqual(item.path, worktreePath)) {
      return false;
    }
    return containsPath(worktreePath, item.path, getPathOps(worktreePath, item.path));
  });
  if (nestedWorktree) {
    throw new Error(`${NESTED_WORKTREE_REMOVAL_PREFIX} ${nestedWorktree.path}`);
  }
}
async function canSafelyRemoveOrphanedWorktreeDirectory(worktreePath, repoPath, home, access3 = {
  statPath: import_promises22.lstat,
  layoutStatPath: import_promises22.stat,
  readPath: readCheckoutMetadata,
  realPath: import_promises22.realpath
}) {
  if (!isRemovalHomeAuthorityResolved(home)) {
    return false;
  }
  if (isDangerousWorktreeRemovalPath(worktreePath, repoPath, home)) {
    return false;
  }
  const pathOps = getPathOps(worktreePath, repoPath);
  const gitFilePath = pathOps.join(worktreePath, ".git");
  return gitFileProvesOrphanedWorktreeDirectory({
    gitFilePath,
    worktreePath,
    repoPath,
    pathOps,
    access: access3
  });
}
function isMissingPathError(error) {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : void 0;
  if (code === "ENOENT" || code === "ENOTDIR") {
    return true;
  }
  let message = "";
  if (error instanceof Error) {
    message = error.message;
  } else if (error && typeof error === "object" && "message" in error) {
    message = String(error.message);
  } else if (typeof error === "string") {
    message = error;
  }
  return /\b(ENOENT|ENOTDIR)\b|no such file or directory|cannot find (?:the )?(?:file|path)|(?:file|path) not found/i.test(
    message
  );
}
async function isWorktreePathMissing(worktreePath, statPath = import_promises22.lstat) {
  try {
    await statPath(worktreePath);
    return false;
  } catch (error) {
    return isMissingPathError(error);
  }
}

// src/shared/concurrency/in-flight-promise-dedupe.ts
var import_node_crypto5 = require("node:crypto");
var MAX_IN_FLIGHT_PROMISE_DEDUPE_ENTRIES = 128;
var MAX_IN_FLIGHT_PROMISE_DEDUPE_KEY_CODE_UNITS = 64 * 1024;
function boundInFlightKey(key2) {
  if (key2.length <= MAX_IN_FLIGHT_PROMISE_DEDUPE_KEY_CODE_UNITS) {
    return key2;
  }
  return `sha256:${(0, import_node_crypto5.createHash)("sha256").update(key2).digest("hex")}`;
}
var InFlightPromiseDedupe = class {
  constructor(maxInFlightMs = 3e4, maxEntries = MAX_IN_FLIGHT_PROMISE_DEDUPE_ENTRIES) {
    this.maxInFlightMs = maxInFlightMs;
    this.maxEntries = Number.isFinite(maxEntries) ? Math.min(MAX_IN_FLIGHT_PROMISE_DEDUPE_ENTRIES, Math.max(0, Math.floor(maxEntries))) : MAX_IN_FLIGHT_PROMISE_DEDUPE_ENTRIES;
  }
  maxInFlightMs;
  entries = /* @__PURE__ */ new Map();
  maxEntries;
  run(key2, load) {
    const retainedKey = boundInFlightKey(key2);
    const existing = this.entries.get(retainedKey);
    if (existing) {
      return existing.promise;
    }
    if (this.entries.size >= this.maxEntries) {
      return Promise.resolve().then(load);
    }
    const promise = Promise.resolve().then(load).finally(() => {
      const entry2 = this.entries.get(retainedKey);
      if (entry2?.promise === promise) {
        if (entry2.timeout) {
          clearTimeout(entry2.timeout);
        }
        this.entries.delete(retainedKey);
      }
    });
    const entry = {
      promise,
      // Expire hung entries alongside renderer timeouts so retries can start fresh Git work.
      timeout: this.maxInFlightMs > 0 ? setTimeout(() => {
        if (this.entries.get(retainedKey)?.promise === promise) {
          this.entries.delete(retainedKey);
        }
      }, this.maxInFlightMs) : null
    };
    this.entries.set(retainedKey, entry);
    return promise;
  }
  clear() {
    for (const entry of this.entries.values()) {
      if (entry.timeout) {
        clearTimeout(entry.timeout);
      }
    }
    this.entries.clear();
  }
};

// src/main/git/repositories/canonical-repo-key.ts
var cache2 = /* @__PURE__ */ new Map();
var inFlight2 = new InFlightPromiseDedupe(3e4);
function peekGitCommonDir(repoPath, options = {}) {
  const runtimeKey = options.wslDistro ? `wsl:${options.wslDistro}` : "local";
  return cache2.get(`${runtimeKey}::${repoPath}`)?.commonDir;
}

// src/main/git/repository-git-cause.ts
function withRepositoryGitCause(repoPath, options, cause, run) {
  if (!hasActiveTraceSink()) {
    return run();
  }
  const commonDir = peekGitCommonDir(repoPath, options);
  const distro = process.platform === "win32" ? parseWslUncPath(repoPath)?.distro : void 0;
  const namespace = process.platform !== "win32" ? "local" : distro ? `wsl:${distro}` : void 0;
  return runWithGitCause(cause, commonDir && namespace ? { namespace, commonDir } : void 0, run);
}

// src/main/git/worktrees/catalog/worktree-scan-cache.ts
var inFlightRawWorktreeGraphs = /* @__PURE__ */ new Map();
var worktreeScanGenerations = /* @__PURE__ */ new Map();
function hasInFlightWorktreeScanForRepo(canonicalRepoPath) {
  const keyPrefix = `${canonicalRepoPath}\0`;
  for (const key2 of inFlightRawWorktreeGraphs.keys()) {
    if (key2.startsWith(keyPrefix)) {
      return true;
    }
  }
  return false;
}
function pruneWorktreeScanGeneration(canonicalRepo) {
  if (!worktreeScanGenerations.has(canonicalRepo)) {
    return;
  }
  if (!hasInFlightWorktreeScanForRepo(canonicalRepo)) {
    worktreeScanGenerations.delete(canonicalRepo);
  }
}
function readSharedRawWorktreeGraph(repoPath, options) {
  if (options.signal?.aborted) {
    return Promise.reject(abortSignalReason(options.signal));
  }
  const canonicalRepo = canonicalWorktreePath(repoPath);
  const generation = worktreeScanGenerations.get(canonicalRepo) ?? 0;
  const admissionTier = resolveGitAdmissionTier(options.admissionTier);
  const effectiveTimeout = options.timeout ?? WORKTREE_LIST_TIMEOUT_MS;
  const key2 = `${canonicalRepo}\0${repoPath}\0${options.wslDistro ?? ""}\0${generation}\0${admissionTier}\0${effectiveTimeout}\0${options.keepDistrosStopped ? "records" : ""}`;
  let scan = inFlightRawWorktreeGraphs.get(key2);
  if (!scan) {
    const sharedOptions = {
      ...options.wslDistro !== void 0 ? { wslDistro: options.wslDistro } : {},
      ...options.admissionTier !== void 0 ? { admissionTier: options.admissionTier } : {},
      // Keep darwin removal flows' worker-thread spawn; it changes only where uv_spawn runs.
      ...options.spawnOnWorkerThread ? { spawnOnWorkerThread: true } : {},
      ...options.keepDistrosStopped ? { keepDistrosStopped: true } : {},
      timeout: effectiveTimeout
    };
    const created = withRepositoryGitCause(
      repoPath,
      sharedOptions,
      { family: "catalog", reason: "worktree-scan", cache: "miss" },
      () => readTranslatedWorktreeGraph(repoPath, sharedOptions)
    ).finally(() => {
      if (inFlightRawWorktreeGraphs.get(key2) === created) {
        inFlightRawWorktreeGraphs.delete(key2);
      }
      pruneWorktreeScanGeneration(canonicalRepo);
    });
    inFlightRawWorktreeGraphs.set(key2, created);
    scan = created;
  }
  return options.signal ? waitForPromiseWithSignal(scan, options.signal) : scan;
}
function listWorktreeGraphSharedStrict(repoPath, options = {}) {
  return readSharedRawWorktreeGraph(repoPath, options);
}

// src/main/git/worktrees/removal/worktree-removal-preflight.ts
var import_promises28 = require("node:fs/promises");
var import_node_path32 = require("node:path");

// src/main/git/source-control/status/porcelain-v1-records.ts
function forEachPorcelainV1Record(stdout, visit) {
  const fields = stdout.split("\0");
  for (let index = 0; index < fields.length; index++) {
    const entry = fields[index];
    if (!entry) {
      continue;
    }
    const paired = entry.length >= 4 && entry[2] === " " && (entry[0] === "R" || entry[0] === "C" || entry[1] === "R" || entry[1] === "C");
    visit(entry, paired ? fields[++index] : void 0);
  }
}

// src/shared/git/paths/git-shared-link-rows.ts
function isAtOrInsideLink(gitPath, links) {
  return links.some(
    (link) => gitPath === link || gitPath.startsWith(link) && gitPath[link.length] === "/"
  );
}

// src/shared/worktree/removal/at-risk-local-files.ts
function hasWorktreeAtRiskLocalFiles(files) {
  return files.count > 0 || !files.complete;
}

// src/main/git/worktrees/removal/hidden-tracked-edits.ts
var import_node_crypto6 = require("node:crypto");
var import_promises23 = require("node:fs/promises");
var import_node_path27 = require("node:path");

// src/main/lib/abort-signal-with-timeout.ts
function abortSignalWithTimeout(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

// src/main/git/command-runner/git-stream-stdout.ts
var import_node_string_decoder = require("node:string_decoder");

// src/main/git/command-runner/git-stream-child-spawn.ts
var import_node_child_process4 = require("node:child_process");
var import_native_process_spawn2 = __toESM(require_native_process_spawn());
var import_posix_group_termination2 = __toESM(require_posix_group_termination());
function resolveMainStreamEnv(spawnOptions) {
  if (spawnOptions.env !== void 0) {
    return spawnOptions.env;
  }
  return spawnOptions.gitEnvRecipe ? applyGitEnvRecipe(spawnOptions.gitEnvRecipe) : baseGitProcessEnv();
}
function spawnGitStreamChild(command, args, spawnOptions) {
  if (process.platform !== "win32" && !command.wsl) {
    if (spawnWorkerReadyNow()) {
      const spawnStartedAt2 = performance.now();
      const child3 = spawnProcessOnWorkerThread({
        program: command.binary,
        args: command.args,
        cwd: command.cwd,
        ...spawnOptions.env !== void 0 ? { env: spawnOptions.env } : spawnOptions.gitEnvRecipe ? { gitEnvRecipe: spawnOptions.gitEnvRecipe } : { gitEnvRecipe: { untranslatedOutput: true } },
        terminationBarrier: true
      });
      child3.stdin.end();
      recordSubprocessSpawn(command.binary, command.args, performance.now() - spawnStartedAt2);
      return { child: child3, ownedGroupChild: null, ownedWorkerGroupChild: child3 };
    }
    const child2 = (0, import_native_process_spawn2.spawnNativeProcess)(
      command.binary,
      command.args,
      {
        cwd: command.cwd,
        env: resolveMainStreamEnv(spawnOptions),
        stdio: spawnOptions.stdio,
        windowsHide: true,
        detached: true
      },
      void 0,
      recordSubprocessSpawn
    );
    return { child: child2, ownedGroupChild: child2, ownedWorkerGroupChild: null };
  }
  const spawnStartedAt = performance.now();
  const boundOutputAfterExit = process.platform === "win32" && classifyGitCommand(args) === "read";
  if (process.platform === "win32" && canSpawnOnWorkerThread()) {
    const child2 = spawnProcessOnWorkerThread({
      program: command.binary,
      args: command.args,
      cwd: command.cwd,
      ...spawnOptions.env !== void 0 ? { env: spawnOptions.env } : spawnOptions.gitEnvRecipe ? { gitEnvRecipe: spawnOptions.gitEnvRecipe } : { gitEnvRecipe: { untranslatedOutput: true } },
      ...boundOutputAfterExit ? { boundOutputAfterExit: true } : {}
    });
    child2.stdin.end();
    recordSubprocessSpawn(command.binary, command.args, performance.now() - spawnStartedAt);
    return { child: child2, ownedGroupChild: null, ownedWorkerGroupChild: null };
  }
  if (command.wslMode === "direct-git") {
    const child2 = (0, import_node_child_process4.spawn)(command.binary, command.args, {
      cwd: command.cwd,
      env: resolveMainStreamEnv(spawnOptions),
      stdio: spawnOptions.stdio,
      windowsHide: true
    });
    recordSubprocessSpawn(command.binary, command.args, performance.now() - spawnStartedAt);
    if (boundOutputAfterExit) {
      boundChildOutputAfterExit(child2);
    }
    return { child: child2, ownedGroupChild: null, ownedWorkerGroupChild: null };
  }
  const {
    gitEnvRecipe: _gitEnvRecipe,
    wslDistro: _wslDistro,
    admissionTier: _admissionTier,
    hostGit: _hostGit,
    ...nativeOptions
  } = spawnOptions;
  const child = (0, import_native_process_spawn2.spawnNativeProcess)(
    command.binary,
    command.args,
    {
      ...nativeOptions,
      env: baseGitProcessEnv(resolveMainStreamEnv(spawnOptions)),
      windowsHide: true,
      cwd: command.cwd
    },
    void 0,
    recordSubprocessSpawn
  );
  if (boundOutputAfterExit) {
    boundChildOutputAfterExit(child);
  }
  return {
    child,
    ownedGroupChild: null,
    ownedWorkerGroupChild: null
  };
}
function attachGitStreamChildTermination(spawned2, isStopping) {
  const { child, ownedGroupChild, ownedWorkerGroupChild } = spawned2;
  let groupTermination;
  let terminationReported = false;
  const terminated = new Promise((resolveTermination) => {
    const reportTermination = () => {
      if (terminationReported) {
        return;
      }
      terminationReported = true;
      resolveTermination();
    };
    if (ownedGroupChild) {
      groupTermination = (0, import_posix_group_termination2.createPosixGroupTermination)(ownedGroupChild, reportTermination);
      ownedGroupChild.once("close", groupTermination.close);
    } else if (ownedWorkerGroupChild) {
      ownedWorkerGroupChild.once("group-terminated", reportTermination);
      ownedWorkerGroupChild.once("group-stop-unverified", () => {
        if (ownedWorkerGroupChild.closed) {
          reportTermination();
        }
      });
      ownedWorkerGroupChild.once("close", () => {
        if (!isStopping() || ownedWorkerGroupChild.ownedGroupStopUnverified) {
          reportTermination();
        }
      });
    } else {
      child.once("close", reportTermination);
    }
    child.on("error", (error) => {
      if (ownedWorkerGroupChild && isWorkerChildStdinWriteError(error)) {
        return;
      }
      if (!child.pid) {
        reportTermination();
      } else if (isAbandonedWorkerChildError(error)) {
        endAbandonedWorkerChild(
          child,
          void 0,
          reportTermination,
          true,
          ownedWorkerGroupChild !== null
        );
      }
    });
  });
  return {
    terminated,
    stop: () => {
      if (groupTermination) {
        void groupTermination.stop();
      } else if (ownedWorkerGroupChild) {
        ownedWorkerGroupChild.stopOwnedGroup();
        ownedWorkerGroupChild.discardOutput();
      } else {
        void killSpawnedCommandTree(child);
      }
    },
    shouldIgnoreError: (error) => ownedWorkerGroupChild !== null && isWorkerChildStdinWriteError(error),
    shouldStopOnError: (error) => Boolean((groupTermination || ownedWorkerGroupChild) && child.pid) && !isAbandonedWorkerChildError(error)
  };
}

// src/main/git/command-runner/git-stream-stdout.ts
async function gitStreamStdout(args, callerOptions) {
  const options = routeLocalGitOptions(callerOptions);
  const maxBuffer = options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER;
  const timeoutMs = gitCommandTimeoutMs(args, options.timeoutMs, options.timeoutMsForTest);
  return runAdmittedWslGit(options, () => streamInSpan(args, options, maxBuffer, timeoutMs));
}
function streamInSpan(args, options, maxBuffer, timeoutMs) {
  const meta = { args, cwd: options.cwd, admissionTier: options.admissionTier };
  return withGitSpan(meta, async (span) => {
    const checkoutRoutingReady = pendingWslDriveCheckoutGitRouting(args, options);
    if (checkoutRoutingReady) {
      await checkoutRoutingReady;
    }
    const disableOptionalLocks = options.optionalLocksDisabled ?? classifyGitCommand(args) === "read";
    const initialEnv = disableOptionalLocks && (options.wslDistro || isWslUncPath(options.cwd)) ? gitOptionalLocksDisabledEnv(options.env) : options.env;
    const gitOptions = {
      cwd: options.cwd,
      ...initialEnv ? { env: initialEnv } : {},
      ...options.wslDistro ? { wslDistro: options.wslDistro } : {},
      ...options.preferWslDirectGit ? { preferWslDirectGit: true } : {},
      ...options.signal ? { signal: options.signal } : {},
      ...options.admissionTier ? { admissionTier: options.admissionTier } : {},
      ...options.useConfiguredFsmonitor ? { useConfiguredFsmonitor: true } : {}
    };
    const readEnvironmentReady = pendingWslDirectGitReadEnvironment(args, gitOptions);
    if (readEnvironmentReady) {
      await readEnvironmentReady;
    }
    let resolved3 = await resolveGitCommandAsync(args, gitOptions);
    const environmentReady = prepareWindowsHostGitEnvironment(
      resolved3,
      gitOptions.env,
      options.signal
    );
    if (environmentReady) {
      gitOptions.env = await environmentReady;
      resolved3 = await resolveGitCommandAsync(args, gitOptions);
    }
    const grant = await acquireGitAdmission({
      args,
      cwd: options.cwd,
      wslDistro: options.wslDistro,
      tier: options.admissionTier,
      signal: options.signal
    });
    span?.setAttribute("git.queue_wait_ms", grant.queueWaitMs);
    span?.setAttribute("git.runs_in", gitRunsIn(resolved3));
    const terminationState = { current: null };
    let streamTimeoutMs = timeoutMs;
    const stream = (command) => new Promise((resolve8, reject) => {
      if (options.signal?.aborted) {
        reject(createAbortError());
        return;
      }
      const stdio = ["ignore", "pipe", "pipe"];
      const gitEnvRecipe = gitOptions.env === void 0 ? {
        nonInteractive: true,
        ...disableOptionalLocks ? { optionalLocksDisabled: true } : {}
      } : void 0;
      const env = gitOptions.env === void 0 ? void 0 : disableOptionalLocks ? gitOptionalLocksDisabledEnv(nonInteractiveGitEnv(gitOptions.env)) : nonInteractiveGitEnv(gitOptions.env);
      const spawnOptions = {
        ...gitOptions.admissionTier ? { admissionTier: gitOptions.admissionTier } : {},
        cwd: options.cwd,
        ...env !== void 0 ? { env } : {},
        ...gitEnvRecipe ? { gitEnvRecipe } : {},
        stdio,
        wslDistro: options.wslDistro,
        windowsHide: true
      };
      try {
        throwIfWslStopTripped();
      } catch (error) {
        reject(error);
        return;
      }
      const spawned2 = spawnGitStreamChild(command, args, spawnOptions);
      const { child } = spawned2;
      let stopping = false;
      const lifecycle = attachGitStreamChildTermination(spawned2, () => stopping);
      terminationState.current = lifecycle.terminated;
      child.on("error", () => {
      });
      child.stdout?.on("error", () => {
      });
      child.stderr?.on("error", () => {
      });
      const stopChild = () => {
        if (stopping) {
          return;
        }
        stopping = true;
        lifecycle.stop();
      };
      let settled = false;
      let timeoutTimer = null;
      let stoppedEarly = false;
      let stdoutBytes = 0;
      let stderr = "";
      let stderrBytes = 0;
      const stdoutDecoder = new import_node_string_decoder.StringDecoder("utf8");
      const stderrDecoder = new import_node_string_decoder.StringDecoder("utf8");
      const cleanup = () => {
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        child.stdout?.off("data", onStdoutData);
        child.stderr?.off("data", onStderrData);
        if ("discardOutput" in child) {
          child.discardOutput();
        }
        child.off("error", onError);
        child.off("close", onClose);
        options.signal?.removeEventListener("abort", onAbort);
        stdoutDecoder.end();
        stderrDecoder.end();
      };
      const finish = (error) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        if (error) {
          reject(Object.assign(error, { stderr, stdoutBytes }));
          return;
        }
        resolve8({ stoppedEarly });
      };
      function onStdoutData(chunk) {
        stdoutBytes += chunk.byteLength;
        if (stdoutBytes > maxBuffer) {
          stopChild();
          finish(new Error("git stdout exceeded maxBuffer."));
          return;
        }
        const decoded = stdoutDecoder.write(chunk);
        if (decoded.length === 0) {
          return;
        }
        let shouldStop;
        try {
          shouldStop = options.onStdout(decoded);
        } catch (error) {
          stopChild();
          finish(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        if (shouldStop === true) {
          stoppedEarly = true;
          stopChild();
          finish(null);
        }
      }
      function onStderrData(chunk) {
        stderrBytes += chunk.byteLength;
        if (stderrBytes > (options.maxStderrBuffer ?? maxBuffer)) {
          stopChild();
          finish(new Error("git stderr exceeded maxBuffer."));
          return;
        }
        stderr += stderrDecoder.write(chunk);
      }
      function onError(error) {
        if (lifecycle.shouldIgnoreError(error)) {
          return;
        }
        if (lifecycle.shouldStopOnError(error)) {
          stopChild();
        }
        finish(error);
      }
      function onClose(code, signal) {
        if (stoppedEarly || code === 0) {
          finish(null);
          return;
        }
        finish(
          Object.assign(new Error(`git exited with ${code ?? signal ?? "unknown"}: ${stderr}`), {
            code,
            signal
          })
        );
      }
      function onAbort() {
        stopChild();
        finish(createAbortError());
      }
      function onTimeout() {
        stopChild();
        finish(new GitCommandTimeoutError(timeoutMs));
      }
      child.stdout?.on("data", onStdoutData);
      child.stderr?.on("data", onStderrData);
      child.on("error", onError);
      child.on("close", onClose);
      options.signal?.addEventListener("abort", onAbort, { once: true });
      if (streamTimeoutMs !== void 0 && streamTimeoutMs > 0) {
        timeoutTimer = setTimeout(onTimeout, streamTimeoutMs);
      }
      if (options.signal?.aborted) {
        onAbort();
      }
    });
    try {
      if (process.platform === "darwin" && !workerDisabled()) {
        const budgetMs = timeoutMs !== void 0 && timeoutMs > 0 ? timeoutMs : null;
        const startedAt = performance.now();
        const readiness = await waitForSpawnWorkerReady(budgetMs, options.signal);
        if (readiness === "aborted" || options.signal?.aborted) {
          throw createAbortError();
        }
        if (budgetMs !== null) {
          const remaining = budgetMs - (performance.now() - startedAt);
          if (readiness === "timed-out" || remaining <= 0) {
            throw new GitCommandTimeoutError(budgetMs);
          }
          streamTimeoutMs = remaining;
        }
      }
      try {
        return await stream(resolved3);
      } catch (error) {
        const stdoutBytes = error && typeof error === "object" ? error.stdoutBytes : null;
        if (stdoutBytes === 0 && directWslGitExitCode(error, resolved3) !== null && !options.signal?.aborted) {
          await terminationState.current;
          const wasMissing = invalidateMissingDirectWslGit(error, resolved3);
          resolved3 = await resolveGitCommandWithoutProbeAsync(args, gitOptions);
          const result = await stream(resolved3);
          disableDirectWslGitAfterSuccessfulFallback(wasMissing, resolved3);
          return result;
        }
        throw error;
      }
    } finally {
      const termination = terminationState.current;
      if (termination) {
        void termination.then(grant.release);
        if (options.terminationBarrier) {
          await termination;
        }
      } else {
        grant.release();
      }
    }
  });
}

// src/main/git/worktrees/removal/hidden-tracked-edits.ts
var MAX_FLAGGED_FILES = 500;
var MAX_FLAGGED_INDEX_BYTES = 4 * 1024 * 1024;
var MAX_HASHED_BYTES = 32 * 1024 * 1024;
function isHiddenTrackedFile(record) {
  return /^[Sa-z] 1[02]/.test(record);
}
async function listHiddenTrackedEdits(worktreePath, options = {}, deadlineMs, mode = "best-effort") {
  const required = mode === "require-complete";
  const signal = abortSignalWithTimeout(options.signal, deadlineMs);
  const execution = {
    cwd: worktreePath,
    wslDistro: options.wslDistro,
    admissionTier: options.admissionTier ?? "background",
    preferWslDirectGit: true,
    signal
  };
  const read2 = async () => {
    const listFlagged = async (args) => {
      const flagged2 = /* @__PURE__ */ new Map();
      let remaining = required ? MAX_FLAGGED_INDEX_BYTES : MAX_FLAGGED_FILES;
      let carry = "";
      const { stoppedEarly } = await gitStreamStdout(args, {
        ...execution,
        onStdout: (chunk) => {
          const records = (carry + chunk).split("\0");
          carry = records.pop() ?? "";
          for (const record of records) {
            if (!isHiddenTrackedFile(record)) {
              continue;
            }
            const match = /^. (\d{6}) ([\da-f]+) 0\t([^"\r\n][^\r\n]*)$/.exec(record);
            if (required && (!match || match[3].includes("\uFFFD"))) {
              throw new Error("Cannot verify a hidden submodule path");
            }
            if (match) {
              flagged2.set(match[3], { mode: match[1], oid: match[2] });
              remaining -= required ? Buffer.byteLength(record) + 1 : 1;
              if (remaining < 0) {
                return true;
              }
            }
          }
          return false;
        }
      });
      return stoppedEarly || carry ? null : flagged2;
    };
    const flagged = await withLocalGitCapabilityCacheForExecution(
      execution,
      (capabilities) => capabilities.runWithFallback(
        "ls-files-sparse",
        () => listFlagged(["ls-files", "--sparse", "-v", "--stage", "-z"]),
        () => listFlagged(["ls-files", "-v", "--stage", "-z"]),
        isGitUsageExitError
      )
    );
    if (!flagged) {
      throw new Error("Incomplete hidden file listing");
    }
    const enabled2 = async (key2) => {
      const { stdout } = await gitExecFileAsync(
        ["config", "--bool", "--get", "--default=true", key2],
        execution
      );
      return stdout.trim() !== "false";
    };
    let fileMode;
    let symlinks;
    let present = 0;
    let bytes = 0;
    let edited = [];
    for (const [path6, entry] of flagged) {
      signal.throwIfAborted();
      const fullPath = (0, import_node_path27.join)(worktreePath, path6);
      const info = await (0, import_promises23.lstat)(fullPath).catch((error) => {
        if (required && !isDefinitiveAbsence(error)) {
          throw error;
        }
        return null;
      });
      if (!info) {
        continue;
      }
      if (required) {
        if (++present > MAX_FLAGGED_FILES || bytes + info.size > MAX_HASHED_BYTES) {
          throw new Error("Cannot verify hidden files within removal limits");
        }
        if (info.isSymbolicLink() && entry.mode === "120000") {
          const target = await (0, import_promises23.readlink)(fullPath, { encoding: "buffer" });
          const hash = (0, import_node_crypto6.createHash)(entry.oid.length === 64 ? "sha256" : "sha1");
          if (hash.update(`blob ${target.length}\0`).update(target).digest("hex") !== entry.oid) {
            return [path6];
          }
          bytes += target.length;
          continue;
        }
        if (!info.isFile()) {
          return [path6];
        }
        if (entry.mode === "120000") {
          symlinks ??= await enabled2("core.symlinks");
          if (symlinks) {
            return [path6];
          }
        } else if (Boolean(info.mode & 64) !== (entry.mode === "100755")) {
          fileMode ??= await enabled2("core.fileMode");
          if (fileMode) {
            return [path6];
          }
        }
      }
      if (info.isFile() && bytes + info.size <= MAX_HASHED_BYTES) {
        bytes += info.size;
        edited.push(path6);
      }
    }
    for (const filterArgs of [["--no-filters"], []]) {
      if (edited.length === 0) {
        break;
      }
      const { stdout } = await gitExecFileAsync(["hash-object", ...filterArgs, "--stdin-paths"], {
        ...execution,
        stdin: `${edited.join("\n")}
`
      });
      const trimmed = stdout.trim();
      const oids = trimmed ? trimmed.split(/\r?\n/) : [];
      if (oids.length !== edited.length) {
        throw new Error("Incomplete hidden file comparison");
      }
      edited = edited.filter((path6, index) => oids[index].trim() !== flagged.get(path6)?.oid);
      const changedLink = required && edited.find((path6) => flagged.get(path6)?.mode === "120000");
      if (changedLink) {
        return [changedLink];
      }
    }
    return edited;
  };
  try {
    return await waitForPromiseWithSignal(read2(), signal);
  } catch (error) {
    if (required || options.signal?.aborted) {
      throw error;
    }
    return [];
  }
}

// src/main/git/worktrees/removal/worktree-at-risk-local-files.ts
var import_promises26 = require("node:fs/promises");
var import_node_path30 = require("node:path");

// src/main/git/worktrees/removal/autostashed-edits.ts
var import_promises24 = require("node:fs/promises");
var import_node_path28 = require("node:path");

// src/main/git/command-runner/git-runtime-options.ts
function gitOptionsForWorktree(cwd, options = {}) {
  return {
    cwd,
    ...options.wslDistro ? { wslDistro: options.wslDistro } : {},
    ...options.signal ? { signal: options.signal } : {},
    ...options.admissionTier ? { admissionTier: options.admissionTier } : {},
    ...options.observeChildTermination ? { observeChildTermination: options.observeChildTermination } : {}
  };
}
function gitReadOptionsForWorktree(cwd, options = {}) {
  return { ...gitOptionsForWorktree(cwd, options), preferWslDirectGit: true };
}

// src/main/git/worktrees/removal/autostashed-edits.ts
var AUTOSTASH_FILES = ["rebase-merge/autostash", "rebase-apply/autostash", "MERGE_AUTOSTASH"];
async function readAutostashCommits(execution) {
  const { cwd, signal } = execution;
  const root = resolveWorktreeHostPath(cwd, execution) ?? cwd;
  const dotGit = (0, import_node_path28.join)(root, ".git");
  const entry = await lstatBigInt(dotGit);
  signal?.throwIfAborted();
  const marker = await readCheckoutMarkerFile(dotGit, entry);
  const base = marker.kind === "file" && !(0, import_node_path28.isAbsolute)(marker.gitdir) ? await (0, import_promises24.realpath)(root) : root;
  const gitDir = marker.kind === "file" ? resolveGitMetadataPath(base, marker.gitdir, execution) : dotGit;
  if (!gitDir || marker.kind === "changed") {
    throw new Error("Cannot verify the Git marker");
  }
  const head = await readAdminRefFile((0, import_node_path28.join)(gitDir, "HEAD"), signal);
  if (head.kind !== "value") {
    throw new Error("Cannot locate the worktree Git directory");
  }
  const commits = /* @__PURE__ */ new Set();
  let complete = true;
  for (const file of AUTOSTASH_FILES) {
    const ref = await tryReadOrFallback(
      () => readAdminRefFile((0, import_node_path28.join)(gitDir, file), signal),
      signal,
      { kind: "unresolved" }
    );
    if (ref.kind === "unresolved" || ref.kind === "missing" && ref.directory) {
      complete = false;
    } else if (ref.kind === "value") {
      commits.add(ref.value);
    }
  }
  return { commits, complete, reftable: head.value === UNRESOLVED_HEAD_REF };
}
async function listAutostashedEdits(worktreePath, options = {}, deadlineMs, limit) {
  let expiresAt = performance.now() + deadlineMs;
  const execution = {
    // Git's own timeout starts after admission. Exclude that same wait from the shared budget.
    observeQueueWait: (ms) => {
      expiresAt += ms;
    },
    timeoutForAttempt: () => {
      const remaining = Math.ceil(expiresAt - performance.now());
      if (remaining <= 0) {
        throw new GitCommandTimeoutError(deadlineMs);
      }
      return remaining;
    },
    ...routeLocalGitOptions(gitReadOptionsForWorktree(worktreePath, options)),
    admissionTier: options.admissionTier ?? "background"
  };
  const paths = /* @__PURE__ */ new Set();
  try {
    const signal = abortSignalWithTimeout(options.signal, deadlineMs);
    const markers = await waitForPromiseWithSignal(
      readAutostashCommits({ ...execution, signal }),
      signal
    );
    const { commits, reftable } = markers;
    let complete = markers.complete;
    if (reftable) {
      execution.timeoutForAttempt();
      const ref = await tryReadOrFallback(() => readMergeAutostash(execution), options.signal, null);
      if (ref === null) {
        complete = false;
      } else if (ref !== void 0) {
        commits.add(ref);
      }
    }
    for (const commit of commits) {
      if (!COMMIT_ID_PATTERN.test(commit)) {
        complete = false;
        continue;
      }
      if (performance.now() >= expiresAt || paths.size >= limit) {
        return { paths, complete: false };
      }
      const listed = await tryReadOrFallback(
        () => listStashedPaths(execution, commit, paths, limit),
        options.signal,
        false
      );
      if (!listed) {
        complete = false;
      }
    }
    return { paths, complete };
  } catch (error) {
    if (options.signal?.aborted) {
      throw error;
    }
    return { paths, complete: false };
  }
}
async function readMergeAutostash(execution) {
  try {
    await gitExecFileAsync(["show-ref", "--exists", "MERGE_AUTOSTASH"], execution);
  } catch (error) {
    if (isMissingShowRef(error)) {
      return void 0;
    }
    throw error;
  }
  const ref = await gitExecFileAsync(
    ["show-ref", "--verify", "--hash", "MERGE_AUTOSTASH"],
    execution
  );
  return ref.stdout.trim();
}
async function listStashedPaths(execution, commit, paths, limit) {
  const { stdout } = await gitExecFileAsync(
    [
      "diff-tree",
      "-m",
      "-r",
      "-z",
      "--name-only",
      "--no-renames",
      "--no-commit-id",
      "--ignore-submodules=none",
      commit,
      "--"
    ],
    { ...execution, maxBuffer: DEFAULT_GIT_MAX_BUFFER }
  );
  const records = stdout.split("\0", limit * 2 + 1);
  const end = records.pop();
  for (const path6 of records) {
    if (!path6) {
      return false;
    }
    paths.add(path6);
    if (paths.size >= limit) {
      return false;
    }
  }
  return records.length > 0 && end === "";
}

// src/main/git/worktrees/removal/regenerable-local-paths.ts
var REGENERABLE_DIRECTORY_NAMES = /* @__PURE__ */ new Set([
  "node_modules",
  "bower_components",
  ".pnpm-store",
  ".yarn",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".angular",
  ".expo",
  ".output",
  ".vite",
  ".turbo",
  ".parcel-cache",
  ".cache",
  "target",
  ".gradle",
  ".dart_tool",
  "Pods",
  "vendor",
  "_build",
  ".terraform",
  "DerivedData",
  ".build",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".tox",
  "coverage",
  ".nyc_output"
]);
var DISPOSABLE_FILE_NAMES = /* @__PURE__ */ new Set([
  ".DS_Store",
  "Thumbs.db",
  "desktop.ini",
  ".eslintcache"
]);
var DISPOSABLE_FILE_SUFFIXES = [".pyc", ".pyo", ".tsbuildinfo", ".log"];
function isRegenerablePath(relativePath) {
  const isDirectory = relativePath.endsWith("/");
  const segments = relativePath.split("/").filter((segment) => segment.length > 0);
  const name = segments.pop() ?? "";
  return segments.some((segment) => REGENERABLE_DIRECTORY_NAMES.has(segment)) || isRegenerableEntry(name, isDirectory);
}
function isRegenerableEntry(name, isDirectory) {
  return isDirectory ? REGENERABLE_DIRECTORY_NAMES.has(name) : isDisposableFileName(name);
}
function isDisposableFileName(name) {
  return DISPOSABLE_FILE_NAMES.has(name) || DISPOSABLE_FILE_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

// src/main/git/worktrees/removal/msbuild-project-output.ts
var import_promises25 = require("node:fs/promises");
var import_node_path29 = require("node:path");
var PROJECT_OUTPUT_DIRECTORY_NAMES = /* @__PURE__ */ new Set(["bin", "obj"]);
var PROJECT_FILE_SUFFIXES = [".csproj", ".fsproj", ".vbproj"];
var MAX_PROJECT_DIRECTORY_ENTRIES = 1e3;
function isProjectOutputDirectoryName(name) {
  return PROJECT_OUTPUT_DIRECTORY_NAMES.has(name.toLowerCase());
}
async function isProjectFileEntry(directory, entry) {
  const lowerName = entry.name.toLowerCase();
  if (!PROJECT_FILE_SUFFIXES.some((suffix) => lowerName.endsWith(suffix))) {
    return false;
  }
  if (!entry.isSymbolicLink()) {
    return entry.isFile();
  }
  try {
    return (await (0, import_promises25.stat)((0, import_node_path29.join)(directory, entry.name))).isFile();
  } catch {
    return false;
  }
}
async function dropProjectOutputPaths(worktreePath, paths, signal) {
  const projectDirectories = /* @__PURE__ */ new Map();
  const hasProjectFile = (relativeDirectory) => {
    let result = projectDirectories.get(relativeDirectory);
    if (!result) {
      result = containsProjectFile((0, import_node_path29.join)(worktreePath, relativeDirectory), signal);
      projectDirectories.set(relativeDirectory, result);
    }
    return result;
  };
  const kept = [];
  for (const relativePath of paths) {
    if (!await isInsideProjectOutput(relativePath, hasProjectFile)) {
      kept.push(relativePath);
    }
  }
  return kept;
}
async function isInsideProjectOutput(relativePath, hasProjectFile) {
  const segments = relativePath.split("/");
  for (let index = 0; index < segments.length - 1; index += 1) {
    if (isProjectOutputDirectoryName(segments[index]) && await hasProjectFile(segments.slice(0, index).join("/"))) {
      return true;
    }
  }
  return false;
}
async function containsProjectFile(directory, signal) {
  if (signal.aborted) {
    return false;
  }
  try {
    let visited = 0;
    for await (const entry of await openDirectory(directory)) {
      if (await isProjectFileEntry(directory, entry)) {
        return true;
      }
      visited += 1;
      if (visited >= MAX_PROJECT_DIRECTORY_ENTRIES || signal.aborted) {
        return false;
      }
    }
    return false;
  } catch {
    return false;
  }
}

// src/main/git/worktrees/removal/worktree-at-risk-local-files.ts
var LIST_IGNORED_ARGS = [
  "ls-files",
  "-z",
  "--others",
  "--ignored",
  "--exclude-standard",
  "--directory",
  "--no-empty-directory"
];
var DEFAULT_DEADLINE_MS = 8e3;
var MAX_LISTED_PATHS = 5e3;
var MAX_VISITED_ENTRIES = 1e3;
var MAX_COMPARED_BYTES = 32 * 1024 * 1024;
var MAX_COMPARED_FILE_BYTES = 4 * 1024 * 1024;
var SAMPLE_PATH_LIMIT = 3;
var MAX_RETURNED_PATHS = 200;
async function readWorktreeAtRiskLocalFiles(args) {
  const parentSignal = args.gitOptions?.signal;
  if (parentSignal?.aborted) {
    throw createAbortError();
  }
  const deadlineMs = args.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const [listing, hiddenEdits, autostash] = await withRepositoryGitCause(
    args.worktreePath,
    args.gitOptions ?? {},
    { family: "status", reason: "at-risk-files", cache: "uncached" },
    () => Promise.all([
      listIgnoredPaths(args.worktreePath, args.gitOptions, deadlineMs),
      // Submodule removal passes null and refuses on any result; hidden edits only warn.
      args.mainCheckoutPath === null ? [] : listHiddenTrackedEdits(args.worktreePath, args.gitOptions, deadlineMs),
      listAutostashedEdits(args.worktreePath, args.gitOptions, deadlineMs, MAX_LISTED_PATHS)
    ])
  );
  const summarize = (paths, complete) => summarizeAtRiskPaths(
    autostash.paths.size ? [.../* @__PURE__ */ new Set([...autostash.paths, ...paths])] : paths,
    complete && autostash.complete
  );
  const signal = abortSignalWithTimeout(parentSignal, deadlineMs);
  const deadline = new Promise((resolve8) => {
    if (signal.aborted) {
      resolve8("unknown");
    }
    signal.addEventListener("abort", () => resolve8("unknown"), { once: true });
  });
  const listedPaths = await Promise.race([
    dropProjectOutputPaths(args.worktreePath, listing.paths, signal),
    deadline
  ]);
  if (listedPaths === "unknown") {
    if (parentSignal?.aborted) {
      throw createAbortError();
    }
    return summarize(args.mainCheckoutPath === null ? listing.paths : [], false);
  }
  if (args.mainCheckoutPath === null) {
    return summarize(listedPaths, listing.complete);
  }
  const worktreeRealPath = await Promise.race([
    (0, import_promises26.realpath)(args.worktreePath).catch(() => args.worktreePath),
    deadline
  ]);
  const budget = {
    entries: MAX_VISITED_ENTRIES,
    bytes: MAX_COMPARED_BYTES,
    signal,
    worktreeRealPath: worktreeRealPath === "unknown" ? args.worktreePath : worktreeRealPath
  };
  const atRiskPaths = [];
  let unverified = false;
  for (const relativePath of [...listedPaths, ...hiddenEdits]) {
    if (!hasBudgetLeft(budget)) {
      unverified = true;
      break;
    }
    const verdict = await Promise.race([
      readEntryVerdict(
        (0, import_node_path30.join)(args.worktreePath, relativePath),
        (0, import_node_path30.join)(args.mainCheckoutPath, relativePath),
        budget
      ),
      deadline
    ]);
    if (verdict === "unsaved") {
      atRiskPaths.push(relativePath);
    } else if (verdict === "unknown") {
      unverified = true;
    }
  }
  if (parentSignal?.aborted) {
    throw createAbortError();
  }
  return summarize(atRiskPaths, listing.complete && !unverified);
}
async function listIgnoredPaths(worktreePath, options = {}, timeoutMs) {
  const paths = [];
  const addPath = (relativePath) => {
    if (relativePath.length > 0 && !isRegenerablePath(relativePath)) {
      paths.push(relativePath);
    }
    return paths.length >= MAX_LISTED_PATHS;
  };
  let carry = "";
  try {
    const result = await gitStreamStdout(LIST_IGNORED_ARGS, {
      cwd: worktreePath,
      wslDistro: options.wslDistro,
      admissionTier: options.admissionTier ?? "background",
      preferWslDirectGit: true,
      ...options.signal ? { signal: options.signal } : {},
      timeoutMs,
      onStdout: (chunk) => {
        const records = (carry + chunk).split("\0");
        carry = records.pop() ?? "";
        return records.some(addPath);
      }
    });
    if (!result.stoppedEarly && carry.length > 0) {
      addPath(carry);
    }
    return { paths, complete: !result.stoppedEarly };
  } catch (error) {
    if (options.signal?.aborted) {
      throw error;
    }
    return { paths, complete: false };
  }
}
async function readEntryVerdict(worktreeEntry, mainEntry, budget) {
  if (!spendBudgetEntry(budget)) {
    return "unknown";
  }
  let info;
  try {
    info = await (0, import_promises26.lstat)(worktreeEntry);
  } catch {
    return "unknown";
  }
  if (info.isSymbolicLink()) {
    return "saved";
  }
  if (info.isDirectory()) {
    return readDirectoryVerdict(worktreeEntry, mainEntry, budget);
  }
  return info.isFile() ? readFileVerdict(worktreeEntry, info.size, mainEntry, budget) : "saved";
}
async function readDirectoryVerdict(worktreeDirectory, mainDirectory, budget) {
  try {
    let hasProjectFile = false;
    const projectOutputNames = [];
    for await (const child of await openDirectory(worktreeDirectory)) {
      if (isRegenerableEntry(child.name, child.isDirectory())) {
        if (!spendBudgetEntry(budget)) {
          return "unknown";
        }
        continue;
      }
      if (child.isDirectory() && isProjectOutputDirectoryName(child.name)) {
        projectOutputNames.push(child.name);
        continue;
      }
      hasProjectFile ||= await isProjectFileEntry(worktreeDirectory, child);
      const verdict = await readEntryVerdict(
        (0, import_node_path30.join)(worktreeDirectory, child.name),
        (0, import_node_path30.join)(mainDirectory, child.name),
        budget
      );
      if (verdict !== "saved") {
        return verdict;
      }
    }
    for (const name of projectOutputNames) {
      if (hasProjectFile) {
        if (!spendBudgetEntry(budget)) {
          return "unknown";
        }
        continue;
      }
      const verdict = await readEntryVerdict(
        (0, import_node_path30.join)(worktreeDirectory, name),
        (0, import_node_path30.join)(mainDirectory, name),
        budget
      );
      if (verdict !== "saved") {
        return verdict;
      }
    }
    return "saved";
  } catch {
    return "unknown";
  }
}
async function readFileVerdict(worktreeFile, size, mainFile, budget) {
  let resolvedMainFile;
  try {
    resolvedMainFile = await (0, import_promises26.realpath)(mainFile);
  } catch (error) {
    return isDefinitiveAbsence(error) ? "unsaved" : "unknown";
  }
  if (isPathInsideOrEqual(budget.worktreeRealPath, resolvedMainFile)) {
    return "unsaved";
  }
  try {
    const mainInfo = await (0, import_promises26.stat)(resolvedMainFile);
    if (!mainInfo.isFile() || mainInfo.size !== size) {
      return "unsaved";
    }
    if (size > MAX_COMPARED_FILE_BYTES || size * 2 > budget.bytes) {
      return "unknown";
    }
    budget.bytes -= size * 2;
    const [worktreeContent, mainContent] = await Promise.all([
      (0, import_promises26.readFile)(worktreeFile, { signal: budget.signal }),
      (0, import_promises26.readFile)(resolvedMainFile, { signal: budget.signal })
    ]);
    return worktreeContent.equals(mainContent) ? "saved" : "unsaved";
  } catch {
    return "unknown";
  }
}
function spendBudgetEntry(budget) {
  budget.entries -= 1;
  return budget.entries >= 0 && !budget.signal.aborted;
}
function hasBudgetLeft(budget) {
  return budget.entries > 0 && !budget.signal.aborted;
}
function summarizeAtRiskPaths(paths, complete) {
  const rank = (relativePath) => /(^|\/)\.env[^/]*\/?$/.test(relativePath) ? 0 : 1;
  const sorted = [...paths].sort(
    (left, right) => rank(left) - rank(right) || left.split("/").length - right.split("/").length || left.localeCompare(right)
  );
  return {
    count: paths.length,
    samplePaths: sorted.slice(0, SAMPLE_PATH_LIMIT),
    paths: sorted.slice(0, MAX_RETURNED_PATHS),
    complete
  };
}

// src/main/git/worktrees/removal/worktree-submodule-repositories.ts
var import_promises27 = require("node:fs/promises");
var import_node_path31 = require("node:path");
var SUBMODULE_CHECK_CONCURRENCY = 4;
var MAX_SCANNED_DIRECTORIES = 1e4;
async function readWorktreeSubmodules(hostWorktreePath, adminDirectory, execution) {
  const deletedRoots = await Promise.all([(0, import_promises27.realpath)(hostWorktreePath), (0, import_promises27.realpath)(adminDirectory)]);
  const [checkoutRoot, adminRoot] = deletedRoots;
  const scan = { repositories: /* @__PURE__ */ new Set(), directories: 0 };
  if (!await collectRepositories((0, import_node_path31.join)(adminRoot, "modules"), scan)) {
    return null;
  }
  const checkouts = [];
  let level = [checkoutRoot];
  while (level.length > 0) {
    const found = await mapWithConcurrency(level, SUBMODULE_CHECK_CONCURRENCY, async (checkout) => {
      const { gitlinks, hasHiddenFiles } = await readCheckoutIndex({ ...execution, cwd: checkout });
      if (checkout !== checkoutRoot) {
        checkouts.push({ path: checkout, hasHiddenFiles });
      }
      return readCheckedOutSubmodules(checkout, gitlinks, execution.wslDistro);
    });
    level = [];
    for (const { submodule, repository } of found.flat()) {
      if (++scan.directories > MAX_SCANNED_DIRECTORIES) {
        return null;
      }
      level.push(submodule);
      if (deletedRoots.some((root) => isPathInsideOrEqual(root, repository)) && !await addRepository(repository, scan)) {
        return null;
      }
    }
  }
  return { checkouts, repositories: scan.repositories };
}
async function hasUnpushedLocalCommits(repository, execution) {
  const repositoryExecution = { ...execution, cwd: repository };
  const gitDirArgs = ["--git-dir=.", "--work-tree=."];
  const { stdout: reflogCommits } = await gitExecFileAsync(
    [
      ...gitDirArgs,
      "rev-list",
      "--walk-reflogs",
      "HEAD",
      "--branches",
      "--glob=refs/stas[h]",
      "--"
    ],
    repositoryExecution
  );
  const { stdout } = await gitExecFileAsync(
    [
      ...gitDirArgs,
      "rev-list",
      "--stdin",
      "--max-count=1",
      "--exclude=refs/tags/*",
      "--all",
      "--not",
      "--remotes"
    ],
    { ...repositoryExecution, stdin: reflogCommits }
  );
  return stdout.trim() !== "";
}
async function readCheckedOutSubmodules(checkout, gitlinks, wslDistro) {
  const submodules = gitlinks.map((gitlink) => (0, import_node_path31.join)(checkout, gitlink));
  const repositories = await Promise.all(
    submodules.map((submodule) => readSubmoduleRepository(submodule, wslDistro))
  );
  return submodules.flatMap((submodule, index) => {
    const repository = repositories[index];
    return repository === null ? [] : [{ submodule, repository }];
  });
}
async function readSubmoduleRepository(submodule, wslDistro) {
  const marker = (0, import_node_path31.join)(submodule, ".git");
  const entry = await (0, import_promises27.lstat)(marker).catch((error) => {
    if (isDefinitiveAbsence(error)) {
      return null;
    }
    throw error;
  });
  if (!entry) {
    if ((await readDirectoryEntries(submodule)).length > 0) {
      throw new Error(`Uninitialized submodule directory is not empty: ${submodule}`);
    }
    return null;
  }
  if (entry.isDirectory()) {
    return (0, import_promises27.realpath)(marker);
  }
  const gitdir = entry.isFile() ? parseGitdirMarkerPayload(await (0, import_promises27.readFile)(marker, "utf8")) : null;
  const resolved3 = gitdir ? resolveGitMetadataPath(submodule, gitdir, { wslDistro }) : null;
  if (!resolved3) {
    throw new Error(`Unreadable submodule marker: ${marker}`);
  }
  return (0, import_promises27.realpath)(resolved3);
}
async function addRepository(repository, scan) {
  if (scan.repositories.has(repository)) {
    return true;
  }
  if ((await readDirectoryEntries((0, import_node_path31.join)(repository, "worktrees"))).length > 0) {
    return false;
  }
  scan.repositories.add(repository);
  return collectRepositories((0, import_node_path31.join)(repository, "modules"), scan);
}
async function collectRepositories(directory, scan) {
  for (const entry of await readDirectoryEntries(directory)) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    if (!entry.isDirectory()) {
      return false;
    }
    if (++scan.directories > MAX_SCANNED_DIRECTORIES) {
      return false;
    }
    const child = (0, import_node_path31.join)(directory, entry.name);
    const found = await isValidGitDirectory(child) ? await addRepository(child, scan) : await collectRepositories(child, scan);
    if (!found) {
      return false;
    }
  }
  return true;
}
async function readDirectoryEntries(directory) {
  try {
    return await (0, import_promises27.readdir)(directory, { withFileTypes: true });
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") {
      return [];
    }
    throw error;
  }
}
async function readCheckoutIndex(execution) {
  const { cwd, env, wslDistro, signal, admissionTier, timeout } = execution;
  const gitlinks = [];
  let hasHiddenFiles = false;
  const readEntry = (entry) => {
    if (entry.startsWith("160000 ", 2)) {
      gitlinks.push(entry.slice(entry.indexOf("	") + 1));
    } else if (!hasHiddenFiles && isHiddenTrackedFile(entry)) {
      hasHiddenFiles = true;
    }
  };
  let carry = "";
  await gitStreamStdout(["ls-files", "-v", "--stage", "-z"], {
    cwd,
    env,
    wslDistro,
    signal,
    admissionTier,
    timeoutMs: timeout,
    // Only gitlink paths are retained, so index size is not a memory risk.
    maxBuffer: Number.MAX_SAFE_INTEGER,
    maxStderrBuffer: 64 * 1024,
    onStdout: (chunk) => {
      const entries = (carry + chunk).split("\0");
      carry = entries.pop() ?? "";
      entries.forEach(readEntry);
    }
  });
  readEntry(carry);
  return { gitlinks, hasHiddenFiles };
}

// src/main/git/worktrees/removal/worktree-removal-preflight.ts
var WorktreeStatusRefusal = class extends Error {
  constructor(message, stdout) {
    super(message);
    this.stdout = stdout;
  }
  stdout;
};
function checkoutExecution(worktreePath, host, adminDirectory) {
  return adminDirectory ? {
    ...host,
    env: { ...process.env, GIT_DIR: (0, import_node_path32.join)(worktreePath, ".git"), GIT_WORK_TREE: worktreePath }
  } : host;
}
async function assertRemovableSubmodules(worktreePath, mayForce, gitOptions, adminDirectory) {
  const { hostWorktreePath, execution: host } = removalCheckExecution(worktreePath, gitOptions);
  const execution = checkoutExecution(worktreePath, host, adminDirectory);
  let gitDir;
  let hasSubmodule;
  try {
    gitDir = adminDirectory ?? await resolveGitDir(worktreePath, gitOptions);
    hasSubmodule = await containsSubmoduleCheckout(hostWorktreePath, execution, gitDir);
  } catch (error) {
    if (execution.signal?.aborted) {
      throw error;
    }
    if (gitDir) {
      try {
        await (0, import_promises28.lstat)(gitDir);
      } catch (statError) {
        if (getErrorCode(statError) === "ENOENT") {
          throw statError;
        }
      }
    }
    throw new Error(SUBMODULE_REMOVAL_REFUSAL);
  }
  if (hasSubmodule && (!mayForce || !await canForceRemoveWorktreeSubmodules(hostWorktreePath, gitDir, host))) {
    throw new Error(SUBMODULE_REMOVAL_REFUSAL);
  }
}
async function assertWorktreeCleanForRemoval(worktreePath, force = false, options = {}, adminDirectory) {
  const { ignoredUntrackedPaths = [], discardSubmoduleWork = false, ...gitOptions } = options;
  if (force && discardSubmoduleWork) {
    return;
  }
  if (force) {
    return assertRemovableSubmodules(worktreePath, true, gitOptions, adminDirectory);
  }
  const { hostWorktreePath, execution: host } = removalCheckExecution(worktreePath, gitOptions);
  const execution = checkoutExecution(worktreePath, host, adminDirectory);
  if (adminDirectory && await containsSubmoduleCheckout(worktreePath, execution, adminDirectory)) {
    throw new WorktreeStatusRefusal(SUBMODULE_DIRTY_REMOVAL_DETAIL);
  }
  const readSubmoduleCheckoutGitDir = async () => {
    if (adminDirectory) {
      return null;
    }
    const gitDir = await resolveGitDir(worktreePath, gitOptions);
    const found = await containsSubmoduleCheckout(hostWorktreePath, execution, gitDir).catch(
      () => false
    );
    return found ? gitDir : null;
  };
  const submoduleCheckoutGitDir = readSubmoduleCheckoutGitDir();
  const dirtyDetail = async () => await submoduleCheckoutGitDir ? SUBMODULE_DIRTY_REMOVAL_DETAIL : DIRTY_WORKTREE_REMOVAL_DETAIL;
  const useNullTerminatedStatus = ignoredUntrackedPaths.length > 0;
  const { stdout } = await gitExecFileAsync(
    cleanStatusArgs(useNullTerminatedStatus),
    execution
  ).catch(async (error) => {
    if (error instanceof Error && "stdout" in error && typeof error.stdout === "string" && /^(?:[ MADRCUT][ MADRCUT]|\?\?) /.test(error.stdout)) {
      throw new WorktreeStatusRefusal(`${await dirtyDetail()} ${error.message}`);
    }
    await submoduleCheckoutGitDir;
    throw error;
  });
  const blockingEntries = useNullTerminatedStatus ? getBlockingUntrackedStatusEntries(stdout, ignoredUntrackedPaths) : null;
  if (blockingEntries ? blockingEntries.length === 0 : !stdout.trim()) {
    const gitDir = await submoduleCheckoutGitDir;
    if (gitDir && !await canForceRemoveWorktreeSubmodules(hostWorktreePath, gitDir, execution)) {
      throw new Error(SUBMODULE_REMOVAL_REFUSAL);
    }
    return;
  }
  const blockingStatus = blockingEntries ? blockingEntries.join("\n") : stdout;
  throw new WorktreeStatusRefusal(await dirtyDetail(), blockingStatus);
}
function removalCheckExecution(worktreePath, options) {
  return {
    hostWorktreePath: resolveWorktreeHostPath(worktreePath, options) ?? worktreePath,
    execution: {
      ...gitExecOptions(worktreePath, options),
      timeout: options.timeout ?? WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS
    }
  };
}
var REMOVAL_STAT_ARGS = [
  "-c",
  "core.checkStat=default",
  "-c",
  "core.trustctime=true"
];
function cleanStatusArgs(nullTerminated) {
  return [
    ...REMOVAL_STAT_ARGS,
    "-c",
    "core.quotePath=false",
    "status",
    "--porcelain",
    ...nullTerminated ? ["-z"] : [],
    "--untracked-files=all",
    // User ignore-submodules config must not hide edits from the dirty check.
    "--ignore-submodules=none"
  ];
}
function booleanCleanStatusArgs() {
  return [
    ...REMOVAL_STAT_ARGS,
    "status",
    "--porcelain",
    "--untracked-files=normal",
    "--no-renames",
    "--ignore-submodules=none"
  ];
}
async function canForceRemoveWorktreeSubmodules(hostWorktreePath, adminDirectory, execution) {
  const refused = new AbortController();
  const signal = AbortSignal.any([
    refused.signal,
    AbortSignal.timeout(WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS),
    ...execution.signal ? [execution.signal] : []
  ]);
  const bounded = { ...execution, signal };
  const losesNoWork = async () => {
    const submodules = await readWorktreeSubmodules(hostWorktreePath, adminDirectory, bounded);
    if (!submodules) {
      return false;
    }
    const checks = [
      ...submodules.checkouts.map(
        (checkout) => () => hasSubmoduleCheckoutLocalWork(checkout, bounded)
      ),
      ...[...submodules.repositories].map(
        (repository) => () => hasUnpushedLocalCommits(repository, bounded)
      )
    ];
    await forEachWithConcurrency(checks, SUBMODULE_CHECK_CONCURRENCY, async (losesWork) => {
      if (!signal.aborted && await losesWork()) {
        refused.abort();
      }
    });
    return !signal.aborted;
  };
  try {
    return await waitForPromiseWithSignal(losesNoWork(), signal);
  } catch {
    return false;
  } finally {
    refused.abort();
  }
}
async function hasSubmoduleCheckoutLocalWork({ path: checkout, hasHiddenFiles }, execution) {
  const { stdout } = await gitExecFileAsync(booleanCleanStatusArgs(), {
    ...execution,
    cwd: checkout
  });
  if (stdout.trim()) {
    return true;
  }
  if (hasHiddenFiles) {
    const edits = await listHiddenTrackedEdits(
      checkout,
      execution,
      WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS,
      "require-complete"
    );
    if (edits.length) {
      return true;
    }
  }
  const ignoredFiles = await readWorktreeAtRiskLocalFiles({
    worktreePath: checkout,
    mainCheckoutPath: null,
    gitOptions: {
      wslDistro: execution.wslDistro,
      signal: execution.signal,
      admissionTier: execution.admissionTier
    }
  });
  return hasWorktreeAtRiskLocalFiles(ignoredFiles);
}
async function containsSubmoduleCheckout(hostWorktreePath, execution, adminDirectory) {
  if (adminDirectory && !await isWorktreePathMissing((0, import_node_path32.join)(adminDirectory, "modules"))) {
    return true;
  }
  const { gitlinks } = await readCheckoutIndex(execution);
  for (const gitlink of gitlinks) {
    if (!await isWorktreePathMissing((0, import_node_path32.join)(hostWorktreePath, gitlink, ".git"))) {
      return true;
    }
  }
  return false;
}
function getBlockingUntrackedStatusEntries(status, ignoredUntrackedPaths) {
  const ignored = ignoredUntrackedPaths.map(
    (entry) => entry.trim().replace(/^[\\/]+/, "").replace(/\\/g, "/")
  ).filter((entry) => entry && !entry.split("/").includes(".."));
  const blocking = [];
  forEachPorcelainV1Record(status, (entry, originalPath) => {
    if (entry.startsWith("?? ") && isAtOrInsideLink(entry.slice(3), ignored)) {
      return;
    }
    blocking.push(originalPath ? `${entry.slice(0, 3)}${originalPath} -> ${entry.slice(3)}` : entry);
  });
  return blocking;
}

// src/main/git/worktrees/removal/half-deleted-checkout-restore.ts
var import_node_path33 = require("node:path");
var import_promises29 = require("node:timers/promises");
var SETTLE_ROUNDS = 5;
var SETTLE_MS = 250;
var IGNORED_FILES_NOTE = "Ignored files such as .env or build folders may already be deleted.";
var RESTORED_NOTE = `Orca put back the files that Git tracks. ${IGNORED_FILES_NOTE}`;
var NOT_RESTORED_NOTE = `Some files were already deleted and Orca could not put all of them back. ${IGNORED_FILES_NOTE}`;
var FORCED_HALF_DELETE_NOTE = "Some files may already be deleted, including uncommitted changes. Orca does not put them back.";
async function restoreHalfDeletedCheckout(root, expectedMarker, options) {
  const signal = options.checkoutDeleteSignal;
  const execution = {
    ...gitExecOptions(root, { ...options, signal }),
    env: { ...process.env, GIT_DIR: (0, import_node_path33.join)(root, ".git"), GIT_WORK_TREE: root },
    admissionExempt: true
  };
  try {
    signal?.throwIfAborted();
    const marker = await readCheckoutMarkerState(root, options);
    if (marker.kind !== "file" || marker.identity !== expectedMarker) {
      return NOT_RESTORED_NOTE;
    }
    for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
      const { stdout } = await gitExecFileAsync(["ls-files", "--deleted", "-v", "-z"], execution);
      const rows = stdout.split("\0").filter(Boolean);
      const missing = rows.filter((row) => row[0] === row[0].toUpperCase());
      if (missing.length === 0) {
        if (rows.length > 0) {
          console.warn(
            `[git] assume-unchanged files not put back in ${root}`,
            rows.map((row) => row.slice(2))
          );
        }
        return rows.length > 0 ? NOT_RESTORED_NOTE : RESTORED_NOTE;
      }
      await gitExecFileAsync(
        ["-c", "core.longPaths=true", "checkout-index", "--quiet", "-z", "--stdin"],
        { ...execution, stdin: missing.map((row) => `${row.slice(2)}\0`).join("") }
      );
      await (0, import_promises29.setTimeout)(SETTLE_MS, void 0, { signal });
    }
  } catch (error) {
    console.warn(`[git] could not restore the half-deleted worktree ${root}`, error);
  }
  return NOT_RESTORED_NOTE;
}

// src/main/git/worktrees/removal/windows-worktree-removal.ts
function usesNativeWindowsRemoval(path6, options) {
  return process.platform === "win32" && !options.wslDistro && !parseWslPath(path6);
}
async function nativeWindowsMarkerMissing(path6, options) {
  if (!usesNativeWindowsRemoval(path6, options)) {
    return false;
  }
  try {
    await lstat((0, import_node_path34.join)(path6, ".git"));
    return false;
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") {
      return true;
    }
    throw error;
  }
}
async function removeWindowsCheckout(repo, root, force, options) {
  let pinnedMarker = options.expectedMarker;
  let forbidMarker = options.forbidAnyMarker ?? false;
  let halfDeletedNote = "";
  await removeHostCheckout(
    root,
    async (checkClean) => {
      if (pinnedMarker === void 0 && !forbidMarker) {
        const initial = await readCheckoutMarkerState(root, options);
        if (initial.kind === "file") {
          pinnedMarker = initial.identity;
        } else if (initial.kind === "other") {
          throw differentCheckoutAtPathError(root);
        }
      }
      return authorizeWindowsCheckout(
        repo,
        root,
        force,
        {
          ...options,
          ...pinnedMarker !== void 0 ? { expectedMarker: pinnedMarker } : {},
          ...forbidMarker ? { forbidAnyMarker: true } : {}
        },
        false,
        checkClean
      );
    },
    options.checkoutDeleteSignal,
    async () => {
      if (forbidMarker) {
        if (!await nativeWindowsMarkerMissing(root, options)) {
          throw differentCheckoutAtPathError(root);
        }
        return false;
      }
      if (pinnedMarker !== void 0) {
        const current = await readCheckoutMarkerState(root, options);
        throwIfSignalAborted(options.checkoutDeleteSignal);
        if (current.kind === "absent") {
          return false;
        }
        if (current.kind !== "file" || current.identity !== pinnedMarker) {
          throw differentCheckoutAtPathError(root);
        }
        return true;
      }
      const markerMissing = await nativeWindowsMarkerMissing(root, options);
      throwIfSignalAborted(options.checkoutDeleteSignal);
      return !markerMissing;
    },
    void 0,
    async () => {
      halfDeletedNote = force ? FORCED_HALF_DELETE_NOTE : await restoreHalfDeletedCheckout(root, pinnedMarker, options);
      return !force;
    }
  ).catch((error) => {
    if (halfDeletedNote && error instanceof Error && !options.checkoutDeleteSignal?.aborted) {
      error.message += ` ${halfDeletedNote}`;
    }
    throw error;
  });
}
async function authorizeWindowsCheckout(repo, root, force, options, beforeTeardown = false, checkClean = true) {
  const signal = options.signal && options.checkoutDeleteSignal && options.signal !== options.checkoutDeleteSignal ? AbortSignal.any([options.signal, options.checkoutDeleteSignal]) : options.checkoutDeleteSignal ?? options.signal;
  options = { ...options, signal, checkoutDeleteSignal: signal };
  const checkStopped = () => throwIfSignalAborted(signal);
  checkStopped();
  try {
    return await authorizeWindowsCheckoutReads(
      repo,
      root,
      force,
      options,
      beforeTeardown,
      checkClean
    );
  } catch (error) {
    checkStopped();
    throw error;
  }
}
async function authorizeWindowsCheckoutReads(repo, root, force, options, beforeTeardown, checkClean) {
  const checkStopped = () => throwIfSignalAborted(options.signal);
  checkStopped();
  const worktrees = await listWorktreeGraphSharedStrict(repo, options);
  checkStopped();
  const current = findRegisteredDeletableWorktree(repo, root, worktrees, CLIENT_REMOVAL_HOME);
  if (isDangerousWorktreeRemovalPath(root, repo, CLIENT_REMOVAL_HOME)) {
    throw new Error(`Refusing to delete protected worktree path: ${root}`);
  }
  if (!current) {
    assertWorktreeDoesNotContainRegisteredWorktree(root, worktrees);
  }
  assertWorktreeUnlockedForRemoval(current ?? void 0);
  const expected = options.knownRemovedWorktree;
  if (current && (expected === null || expected && (current.branch !== expected.branch || expected.head && current.head !== expected.head))) {
    throw new Error(
      `A different checkout is now at ${root}; Orca left it in place. Delete it again to remove it.`
    );
  }
  let entry;
  try {
    entry = await lstat(root);
    checkStopped();
  } catch (error) {
    checkStopped();
    if (getErrorCode(error) === "ENOENT") {
      return false;
    }
    throw error;
  }
  if (!entry.isDirectory() || entry.isSymbolicLink()) {
    throw new Error(`Refusing to delete unregistered worktree path: ${root}`);
  }
  const markerMissing = await nativeWindowsMarkerMissing(root, options);
  checkStopped();
  if (markerMissing) {
    if (beforeTeardown) {
      const names = await readdir(root);
      checkStopped();
      if (names.length > 0) {
        throw unregisteredFolderRefusal(root);
      }
    }
    return false;
  }
  const verifyPinnedMarker = async () => {
    if (options.forbidAnyMarker) {
      if (!await nativeWindowsMarkerMissing(root, options)) {
        throw differentCheckoutAtPathError(root);
      }
      return false;
    }
    if (options.expectedMarker !== void 0) {
      const markerState = await readCheckoutMarkerState(root, options);
      checkStopped();
      if (markerState.kind === "absent") {
        if (beforeTeardown) {
          const names = await readdir(root);
          checkStopped();
          if (names.length > 0) {
            throw unregisteredFolderRefusal(root);
          }
        }
        return false;
      }
      if (markerState.kind !== "file" || markerState.identity !== options.expectedMarker) {
        throw differentCheckoutAtPathError(root);
      }
    }
    return true;
  };
  if (!await verifyPinnedMarker()) {
    return false;
  }
  const safe = await canSafelyRemoveOrphanedWorktreeDirectory(root, repo, CLIENT_REMOVAL_HOME);
  checkStopped();
  if (!safe) {
    throw new Error(`Refusing to delete unregistered worktree path: ${root}`);
  }
  if (!current && !force) {
    throw new Error(ORPHANED_WORKTREE_DIRECTORY_MESSAGE);
  }
  const marker = (0, import_node_path34.join)(root, ".git");
  const pointer = await readCheckoutMarkerFile(marker, await lstatBigInt(marker));
  if (pointer.kind !== "file" || pointer.gitdir !== pointer.gitdir.trim()) {
    throw differentCheckoutAtPathError(root);
  }
  const admin = (0, import_node_path34.resolve)(root, pointer.gitdir);
  checkStopped();
  try {
    await lstat((0, import_node_path34.join)(admin, "locked"));
    checkStopped();
    throw new Error("Cannot remove a locked worktree. Unlock it before deleting.");
  } catch (error) {
    checkStopped();
    if (getErrorCode(error) !== "ENOENT") {
      throw error;
    }
  }
  if (checkClean && (!force || beforeTeardown && current && !options.discardSubmoduleWork)) {
    await assertWorktreeCleanForRemoval(root, force, options, admin);
    checkStopped();
    return authorizeWindowsCheckoutReads(repo, root, force, options, beforeTeardown, false);
  }
  if (!await verifyPinnedMarker()) {
    return false;
  }
  checkStopped();
  return true;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  authorizeWindowsCheckout,
  removeWindowsCheckout
});
