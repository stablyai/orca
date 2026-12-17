import type { Rollup } from 'vite'
import {
  AGENT_SESSION_STARTUP_RPC_ROOT_SUFFIXES,
  BACKEND_READY_BOOT_ROOT_SUFFIXES,
  DESKTOP_BOOT_ROOT_SUFFIXES,
  DESKTOP_DEFERRED_STARTUP_ROOT_SUFFIXES,
  ORCHESTRATION_DB_ROOT_SUFFIXES,
  PLUGIN_CATALOG_ROOT_SUFFIXES,
  PLUGIN_STARTUP_ROOT_SUFFIXES,
  PRE_READY_LEAF_ROOT_SUFFIXES,
  WORKSPACE_CLEANUP_RUNNER_ROOT_SUFFIXES,
  WSL_CLI_RECONCILIATION_ROOT
} from './main-chunk-classification-rules'
import { collectChunkClosure } from './main-chunk-isolation-guard'
import { normalizeModulePath } from './main-chunk-entry-groups'

// The in-app browser graph may only load after whenReady.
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

// These roots load dynamically even without browser use. Follow every static dependency of each.
const IDLE_ROOTS = [
  ...PRE_READY_LEAF_ROOT_SUFFIXES,
  ...BACKEND_READY_BOOT_ROOT_SUFFIXES,
  ...DESKTOP_BOOT_ROOT_SUFFIXES,
  ...DESKTOP_DEFERRED_STARTUP_ROOT_SUFFIXES,
  ...PLUGIN_STARTUP_ROOT_SUFFIXES,
  ...PLUGIN_CATALOG_ROOT_SUFFIXES,
  ...AGENT_SESSION_STARTUP_RPC_ROOT_SUFFIXES,
  ...ORCHESTRATION_DB_ROOT_SUFFIXES,
  ...WORKSPACE_CLEANUP_RUNNER_ROOT_SUFFIXES,
  WSL_CLI_RECONCILIATION_ROOT,
  '/src/main/ipc/register-core-handlers/register-core-handlers.ts',
  '/src/main/ipc/wsl/wsl-move-driver-wiring.ts',
  '/src/main/ipc/wsl/lazy-wsl-drive-project-handlers.ts',
  '/src/main/persistence/moving-wsl-projects/startup/wsl-move-main-startup.ts'
]

const IDLE_CHUNKS = new Set([
  'index',
  'backend-entry',
  'main-startup',
  'main-lazy-wsl-startup',
  'main-lazy-wsl-ipc',
  'main-lazy-remote',
  'main-lazy-codex-session-backfill',
  'packed-backend-lazy-agent-cli-update'
])

export function assertBrowserHubInLazyBrowserChunk(
  byFileName: Map<string, Rollup.OutputChunk>
): void {
  const missing = new Set<string>(LAZY_BROWSER_HUB_MODULE_SUFFIXES)
  for (const chunk of byFileName.values()) {
    const ids = Object.keys(chunk.modules).map(normalizeModulePath)
    for (const suffix of LAZY_BROWSER_HUB_MODULE_SUFFIXES) {
      if (!ids.some((id) => id.endsWith(suffix))) {
        continue
      }
      if (chunk.name !== 'main-lazy-browser') {
        throw new Error(
          `[main-chunk-budget-guard] "${suffix}" landed in "${chunk.fileName}" instead of main-lazy-browser.`
        )
      }
      missing.delete(suffix)
    }
    if (
      IDLE_CHUNKS.has(chunk.name) ||
      ids.some((id) => IDLE_ROOTS.some((suffix) => id.endsWith(suffix)))
    ) {
      if (
        collectChunkClosure(chunk, byFileName, false).some(
          (dep) => dep.name === 'main-lazy-browser'
        )
      ) {
        throw new Error(
          `[main-chunk-budget-guard] Startup chunk "${chunk.fileName}" statically reaches main-lazy-browser. Use loadBrowserHub() on demand.`
        )
      }
    }
  }
  if (missing.size > 0) {
    throw new Error(
      `[main-chunk-budget-guard] Missing browser hub modules: ${[...missing].join(', ')}`
    )
  }
}
