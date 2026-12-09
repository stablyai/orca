import type { Plugin } from 'vite'
import { createInheritedOrcaIdentityDropBanner } from './inherited-orca-identity-banner'

const MAIN_RUNTIME_FILE_NAME = 'main-runtime.js'
const MAIN_RUNTIME_MAP_FILE_NAME = `${MAIN_RUNTIME_FILE_NAME}.map`
const MAIN_COMPILE_CACHE_DIRNAME = 'node-compile-cache'
const GENERATE_COMPILE_CACHE_ENV = 'ORCA_GENERATE_COMPILE_CACHE'
const MACOS_COMPILE_CACHE_APP_ID = 'com.stablyai.orca'

/** Enable the shipped portable compile cache beside app.asar, or per-user cache on macOS, before requiring main-runtime.js. */
export function createMainCompileCacheEnableBanner(): string {
  return `;(() => {
  try {
    const { app } = require('electron')
    if (!app || !app.isPackaged) return
    const mod = require('node:module')
    if (typeof mod.enableCompileCache !== 'function') return
    const path = require('node:path')
    if (process.platform === 'darwin') {
      if (process.env[${JSON.stringify(GENERATE_COMPILE_CACHE_ENV)}] || process.env.NODE_COMPILE_CACHE) return
      const home = require('node:os').homedir()
      const version = typeof app.getVersion === 'function' ? app.getVersion().trim() : ''
      if (!home || !version || /[\\\\/]/.test(version) || version === '.' || version === '..') return
      mod.enableCompileCache({
        directory: path.join(home, 'Library', 'Caches', ${JSON.stringify(MACOS_COMPILE_CACHE_APP_ID)}, ${JSON.stringify(MAIN_COMPILE_CACHE_DIRNAME)}, version)
      })
      return
    }
    const dir = path.resolve(__dirname, '..', '..', '..', ${JSON.stringify(MAIN_COMPILE_CACHE_DIRNAME)})
    const generating = process.env[${JSON.stringify(GENERATE_COMPILE_CACHE_ENV)}] === '1'
    if (!generating) {
      const fs = require('node:fs')
      const prefix = process.version + '-' + process.arch + '-'
      const tags = fs.existsSync(dir)
        ? fs
            .readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
        : []
      if (tags.length === 0) return
      if (process.platform !== 'win32') {
        const readOnly = (target) => {
          try {
            fs.accessSync(target, fs.constants.W_OK)
            return false
          } catch (err) {
            return Boolean(err && (err.code === 'EACCES' || err.code === 'EROFS' || err.code === 'EPERM'))
          }
        }
        if (!readOnly(dir) || tags.some((entry) => !readOnly(path.join(dir, entry.name)))) return
      }
    }
    mod.enableCompileCache({ directory: dir, portable: true })
  } catch {}
})();
`
}

/**
 * Moves the large CommonJS `index.js` bundle to `main-runtime.js` in the same `out/main/`
 * directory (preserving `__dirname` and hidden sourcemap line offsets) and leaves a tiny
 * `index.js` CJS shim. Electron loads `package.json#main` through Node's ESM `ModuleLoader`,
 * which pins the entry file's full source string in `Module.<symbol node:module_source>` forever;
 * loading the runtime bundle via `require('./main-runtime.js')` avoids retaining a second ~7.5 MiB
 * copy of the main bundle source in V8 heap.
 */
export function createMainCjsEntryShimPlugin(): Plugin {
  return {
    name: 'orca-main-cjs-entry-shim',
    generateBundle(_options, bundle) {
      const entry = bundle['index.js']
      if (!entry || entry.type !== 'chunk') {
        return
      }
      this.emitFile({
        type: 'asset',
        fileName: MAIN_RUNTIME_FILE_NAME,
        source: entry.code
      })
      const entryMap = bundle['index.js.map']
      if (entryMap && entryMap.type === 'asset') {
        this.emitFile({
          type: 'asset',
          fileName: MAIN_RUNTIME_MAP_FILE_NAME,
          source: entryMap.source
        })
        delete bundle['index.js.map']
      }
      entry.code = `${createInheritedOrcaIdentityDropBanner()}${createMainCompileCacheEnableBanner()}module.exports = require('./${MAIN_RUNTIME_FILE_NAME}')\n`
    }
  }
}
