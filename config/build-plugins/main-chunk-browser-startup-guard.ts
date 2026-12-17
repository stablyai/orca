import type { Rollup } from 'vite'
import { normalizeModulePath } from './main-chunk-entry-groups'

// The in-app browser graph (~400 KB minified) loads after whenReady, never before the first window.
const BROWSER_HUB_MODULE_SUFFIXES = [
  '/src/main/browser/guest-lifecycle/manager/browser-manager.ts',
  '/src/main/browser/sessions/profiles/browser-session-registry.ts',
  '/src/main/browser/document-preview/doc-preview-protocol.ts'
] as const

export function assertBrowserHubOutOfPreWhenReady(
  preWhenReadyChunks: readonly Rollup.OutputChunk[]
): void {
  for (const chunk of preWhenReadyChunks) {
    const hub = Object.keys(chunk.modules)
      .map(normalizeModulePath)
      .find((id) => BROWSER_HUB_MODULE_SUFFIXES.some((suffix) => id.endsWith(suffix)))
    if (hub) {
      throw new Error(
        `[main-chunk-budget-guard] "src/${hub.split('/src/').pop()}" entered the synchronous ` +
          `startup closure via "${chunk.fileName}". Reach it through ` +
          `src/main/browser/loaded-browser-singletons.ts or a dynamic import.`
      )
    }
  }
}

// Idle profiles never load the hub; any static edge from a startup root drags it into a boot chunk.
const LAZY_BROWSER_HUB_MODULE_SUFFIXES = [
  '/src/main/browser/guest-lifecycle/manager/browser-manager.ts',
  '/src/main/browser/sessions/profiles/browser-session-registry.ts',
  '/src/main/browser/sessions/browser-session-startup.ts',
  '/src/main/ipc/browser/browser.ts'
] as const

export function assertBrowserHubInLazyBrowserChunk(
  mainChunks: readonly Rollup.OutputChunk[]
): void {
  for (const chunk of mainChunks) {
    const chunkName = chunk.fileName.split('/').pop() ?? chunk.fileName
    if (chunkName.startsWith('main-lazy-browser-')) {
      continue
    }
    const hub = Object.keys(chunk.modules)
      .map(normalizeModulePath)
      .find((id) => LAZY_BROWSER_HUB_MODULE_SUFFIXES.some((suffix) => id.endsWith(suffix)))
    if (hub) {
      throw new Error(
        `[main-chunk-budget-guard] "src/${hub.split('/src/').pop()}" landed in "${chunk.fileName}" ` +
          `instead of main-lazy-browser. Reach it through src/main/browser/hub/browser-hub-loader.ts.`
      )
    }
  }
}
