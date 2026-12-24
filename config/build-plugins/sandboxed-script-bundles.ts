import { resolve } from 'node:path'
import { build, type Plugin } from 'vite'
import { verifySandboxPreloadImports } from '../scripts/desktop-build/output-contracts/sandbox-preload-imports.mjs'
import {
  BROWSER_EXTENSION_CONTENT_SCRIPT_FILE,
  BROWSER_EXTENSION_WORKER_SHIM_FILE
} from '../../src/shared/browser/extensions/browser-extension-worker-api'

type BundledScript = { code: string; moduleIds: string[] }

const SANDBOXED_MINIFY: 'oxc' | false = process.env.ORCA_UNMINIFIED_MAIN === '1' ? false : 'oxc'

// Keep ASCII escapes so V8 stores preload scripts as one-byte strings in every renderer.
export const ONE_BYTE_UNMINIFIED_OUTPUT = {
  charset: 'ascii',
  comments: { legal: true, annotation: true, jsdoc: false }
} as const

const GUEST_PRELOADS = [
  { entry: 'src/preload/agent-popups.ts', fileName: 'agent-popups-preload.js' },
  { entry: 'src/preload/browser-extension-preload.ts', fileName: 'browser-extension-preload.js' },
  { entry: 'src/preload/browser-guest.ts', fileName: 'browser-guest-preload.js' },
  {
    entry: 'src/preload/browser-offscreen-page.ts',
    fileName: 'browser-offscreen-page-preload.js'
  },
  {
    entry: 'src/preload/browser-shared-worker-guard.ts',
    fileName: 'browser-shared-worker-guard-preload.js'
  },
  {
    entry: 'src/preload/browser-system-dialogs.ts',
    fileName: 'browser-system-dialogs-preload.js'
  },
  { entry: 'src/preload/doc-preview-link.ts', fileName: 'doc-preview-link-preload.js' },
  { entry: 'src/preload/pet-window.ts', fileName: 'pet-window-preload.js' },
  { entry: 'src/preload/plugin-frame-guest.ts', fileName: 'plugin-frame-guest-preload.js' }
]

const WORKER_SHIM = {
  entry: 'src/preload/browser-extension-worker-shim.ts',
  fileName: BROWSER_EXTENSION_WORKER_SHIM_FILE
}
const CONTENT_SCRIPT = {
  entry: 'src/preload/browser-extension-content-script-api.ts',
  fileName: BROWSER_EXTENSION_CONTENT_SCRIPT_FILE
}

/**
 * One dependency-free script, valid for importScripts, as a side-effect module import and as a
 * content script. Why a separate build: as a second Rollup entry its modules would land in a chunk
 * shared with the sandboxed preload, which cannot load chunks.
 */
async function bundleScript(
  entry: string,
  fileName: string,
  format: 'iife' | 'cjs' = 'iife'
): Promise<BundledScript> {
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: SANDBOXED_MINIFY,
      target: 'es2022',
      lib: {
        entry: resolve(entry),
        formats: [format],
        name: 'orcaBrowserExtensionScript',
        fileName: () => fileName
      },
      rollupOptions: { external: ['electron'], output: ONE_BYTE_UNMINIFIED_OUTPUT }
    }
  })
  for (const output of Array.isArray(result) ? result : [result]) {
    if (!('output' in output)) {
      continue
    }
    for (const chunk of output.output) {
      if (chunk.type === 'chunk' && chunk.isEntry) {
        if (format === 'cjs') {
          await verifySandboxPreloadImports(chunk.code)
        }
        return { code: chunk.code, moduleIds: chunk.moduleIds }
      }
    }
  }
  throw new Error(`The ${fileName} build produced no script`)
}

export function bundleBrowserExtensionWorkerShim(): Promise<BundledScript> {
  return bundleScript(WORKER_SHIM.entry, WORKER_SHIM.fileName)
}

export function bundleBrowserExtensionContentScript(): Promise<BundledScript> {
  return bundleScript(CONTENT_SCRIPT.entry, CONTENT_SCRIPT.fileName)
}

/** Independent builds prevent sandboxed scripts from acquiring shared main-process chunks. */
export function createSandboxedScriptBundlesPlugin(): Plugin {
  return {
    name: 'orca-sandboxed-script-bundles',
    async buildStart() {
      const scripts = [WORKER_SHIM, CONTENT_SCRIPT, ...GUEST_PRELOADS]
      const results = await Promise.all(
        scripts.map((script) => {
          const format = GUEST_PRELOADS.includes(script) ? 'cjs' : 'iife'
          return bundleScript(script.entry, script.fileName, format).then((bundled) => ({
            fileName: script.fileName,
            bundled
          }))
        })
      )
      for (const { fileName, bundled } of results) {
        for (const id of bundled.moduleIds) {
          this.addWatchFile(id)
        }
        this.emitFile({ type: 'asset', fileName, source: bundled.code })
      }
    }
  }
}
