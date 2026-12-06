import type { Plugin } from 'vite'
import { MAIN_COMPILE_CACHE_DIRNAME } from '../../src/main/startup/main-compile-cache'
import { createInheritedOrcaIdentityDropBanner } from './inherited-orca-identity-banner'

const MAIN_RUNTIME_FILE_NAME = 'main-runtime.js'
const MAIN_RUNTIME_MAP_FILE_NAME = `${MAIN_RUNTIME_FILE_NAME}.map`

/** Enable Node's portable compile cache in packaged main before requiring the runtime bundle. */
export function createMainCompileCacheEnableBanner(): string {
  return `;(() => {
  try {
    const { app } = require('electron')
    if (!app || !app.isPackaged) return
    const mod = require('node:module')
    if (typeof mod.enableCompileCache !== 'function') return
    const version = typeof app.getVersion === 'function' ? String(app.getVersion()).trim() : ''
    if (!version || version === '.' || version === '..' || /[/\\\\\\0]/.test(version)) return
    const os = require('node:os')
    const path = require('node:path')
    const env = process.env
    const abs = (value) => {
      const trimmed = typeof value === 'string' ? value.trim() : ''
      return trimmed && path.isAbsolute(trimmed) ? trimmed : ''
    }
    const homeDir = () => {
      try {
        return abs(os.homedir())
      } catch {
        return ''
      }
    }
    let root = ''
    if (process.platform === 'darwin') {
      const home = abs(env.HOME) || homeDir()
      if (home) root = path.join(home, 'Library', 'Caches', 'Orca')
    } else if (process.platform === 'win32') {
      const local = abs(env.LOCALAPPDATA)
      if (local) {
        root = path.join(local, 'Orca')
      } else {
        const profile = abs(env.USERPROFILE) || homeDir()
        if (profile) root = path.join(profile, 'AppData', 'Local', 'Orca')
      }
    } else {
      const xdg = abs(env.XDG_CACHE_HOME)
      if (xdg) {
        root = path.join(xdg, 'orca')
      } else {
        const home = abs(env.HOME) || homeDir()
        if (home) root = path.join(home, '.cache', 'orca')
      }
    }
    if (!root) return
    mod.enableCompileCache({
      directory: path.join(root, ${JSON.stringify(MAIN_COMPILE_CACHE_DIRNAME)}, version),
      portable: true
    })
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
