var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// ../entry2.ts
var entry2_exports = {};
__export(entry2_exports, {
  assertNothingHeldOnWindows: () => assertNothingHeldOnWindows
});
module.exports = __toCommonJS(entry2_exports);

// src/main/git/worktrees/worktree-operation-options.ts
var WORKTREE_ADD_TIMEOUT_MAX_MS = 30 * 6e4;
var WORKTREE_CREATE_PREPARATION_TTL_MS = 5 * 6e4;
var WORKTREE_PREPARATION_OVERHEAD_BUDGET_MS = 5 * 6e4;
function getErrorCode(error) {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : void 0;
}

// src/main/filesystem/windows-held-entry.ts
var import_node_path = require("node:path");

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
var readdirWithFileTypes = (path) => nativeFs().promises.readdir(path, { withFileTypes: true });
var rename = (oldPath, newPath) => nativeFs().promises.rename(oldPath, newPath);

// src/main/filesystem/windows-held-entry.ts
async function assertNothingHeldOnWindows(root) {
  if (process.platform !== "win32" || !await hasOpenEntries(root)) {
    return;
  }
  const folders = [root];
  for (let folder = folders.pop(); folder !== void 0; folder = folders.pop()) {
    for (const entry of await readdirWithFileTypes(folder).catch(() => [])) {
      const path = (0, import_node_path.join)(folder, entry.name);
      if (await hasOpenEntries(path) && entry.isDirectory()) {
        folders.push(path);
      }
    }
  }
}
async function hasOpenEntries(path) {
  try {
    await rename(path, path);
    return false;
  } catch (error) {
    if (getErrorCode(error) === "EBUSY") {
      throw error;
    }
    return true;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  assertNothingHeldOnWindows
});
