import type { Rollup } from 'vite'
import { CLI_MAIN_ENTRY_NAMES } from './cli-main-entry-names'
import {
  PACKED_BACKEND_AGENT_SESSION_CHUNK,
  PACKED_BACKEND_ORCHESTRATION_DB_CHUNK,
  PACKED_BACKEND_WORKSPACE_CLEANUP_CHUNK,
  TERMINAL_EMULATION_CHUNK
} from './main-chunk-classification-rules'
import {
  MAIN_LAZY_DOMAIN_RULES,
  PACKED_BACKEND_LAZY_CHUNK_PREFIX,
  PACKED_BACKEND_LAZY_DOMAIN_CHUNKS,
  PACKED_LAZY_CHUNK_PREFIX
} from './main-lazy-chunk-classification'

export {
  classifyMainLazyChunk,
  classifyPackedBackendLazyChunk,
  MAIN_LAZY_DOMAIN_RULES,
  normalizeModulePath,
  PACKED_BACKEND_LAZY_CHUNK_PREFIX,
  PACKED_BACKEND_LAZY_DOMAIN_CHUNKS,
  PACKED_LAZY_CHUNK_PREFIX
} from './main-lazy-chunk-classification'

// Explicit non-CLI entries unpacked in config/electron-builder.config.cjs.
export const UNPACKED_MAIN_WORKER_ENTRY_NAMES = [
  'daemon-entry',
  'daemon-relay-entry',
  'session-scanner-service-entry',
  'wsl-transcript-fs-process-entry',
  'foreign-sqlite-reader-entry',
  'agent-identity-worker-entry',
  'imessage-worker-entry',
  'bots-db-worker-entry',
  'orchestration-reader-entry',
  'session-search-worker-entry',
  'journal-sql-worker-entry',
  'journal-sql-reader-entry',
  'plugin-host-entry',
  'browser-extension-native-host-supervisor-entry',
  'computer-sidecar',
  'parcel-watcher-process-entry',
  'orcad/orcad-local-serve-selection-entry'
] as const

export const UNPACKED_MAIN_ENTRY_NAMES = [
  ...UNPACKED_MAIN_WORKER_ENTRY_NAMES,
  ...CLI_MAIN_ENTRY_NAMES
] as const

// Tiny pure-Node worker and hot CLI entries kept in a minimal core chunk so neither
// short-lived workers nor ordinary CLI connections load large CLI/daemon startup bundles.
export const LIGHTWEIGHT_CORE_ENTRY_NAMES = [
  'command-path-directory-worker-entry',
  'daemon/endpoint/publication/daemon-socket-endpoint-path',
  'backend/node-service-environment',
  'worker-threads/worker-send-ledger',
  'worker-threads/worker-thread-entry-path',
  'worker-threads/worker-thread-spawn',
  'utility-worker-host-entry'
] as const

export const LIGHTWEIGHT_WORKER_ENTRY_NAMES = [
  ...LIGHTWEIGHT_CORE_ENTRY_NAMES,
  'page-metadata-worker-entry',
  'port-scan-command-worker-entry',
  'workspace-space-scan-worker-entry',
  'worktree-stat-worker-entry',
  'worker-thread-child-process-entry',
  'browser-extension-manifest-worker-entry',
  'cdp-screenshot-stitch-worker-entry'
] as const

export const WATCHDOG_WORKER_ENTRY_NAMES = ['main-thread-hang-watchdog-entry'] as const
// The dictation worker reaches only a few KB of speech helpers it shares with main; its own bucket
// keeps it from loading the ~1 MB codex/profile-state/scanner closure behind packed-worker-zodfree.
export const STT_WORKER_ENTRY_NAMES = ['stt-worker', 'speech-migration-worker-entry'] as const

// Isolate session-scanner and session-search workers from mega CLI/daemon/worker startup bundles
// so each V8 isolate loads only transcript/search code instead of ~4.5 MB of unrelated modules.
export const SESSION_SCANNER_WORKER_ENTRY_NAMES = [
  'session-scanner-service-entry',
  'session-search-worker-entry'
] as const

// Isolate Zod-free unpacked/packed workers from mega CLI/daemon/worker startup bundles
// so each V8 isolate stays small instead of loading ~4.5 MB of unrelated modules (~35 MB V8 heap).
export const ZOD_FREE_WORKER_ENTRY_NAMES = [
  'imessage-worker-entry',
  'agent-identity-worker-entry',
  'orchestration-reader-entry',
  'worktree-catalog-worker-entry',
  'profile-state-writer-worker-entry',
  'codex-project-trust-worker-entry',
  'codex-history-disk-usage-worker-entry',
  'codex-rollout-history-references-worker-entry',
  'computer-sidecar',
  'github-cache-writer-worker-entry',
  'parcel-watcher-process-entry',
  'wsl-transcript-fs-process-entry',
  ...STT_WORKER_ENTRY_NAMES,
  'warp-theme-parser-worker'
] as const

// Small Zod-using workers isolated from journal/markdown/CLI/daemon startup bundles.
export const ZOD_LIGHT_WORKER_ENTRY_NAMES = [
  'runtime-environment-store-worker-entry',
  'bots-db-worker-entry',
  'foreign-sqlite-reader-entry'
] as const

export const UNPACKED_CHUNK_PREFIX = 'node-'

// Priority-ordered downward-closed chunk tiers so Rolldown's default recursive dependency
// inclusion preserves every isolation boundary alongside preserveEntrySignatures: 'exports-only'.
export const MAIN_CHUNK_TIERS: readonly { name: string; priority: number }[] = [
  { name: `${UNPACKED_CHUNK_PREFIX}worker-core`, priority: 68 },
  { name: `${UNPACKED_CHUNK_PREFIX}zod`, priority: 67 },
  { name: `${UNPACKED_CHUNK_PREFIX}yaml`, priority: 66.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-page-parser`, priority: 66.25 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-shared-journal`, priority: 66.15 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-shared-journal-writer`, priority: 66.1 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-shared`, priority: 66 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-login-shell`, priority: 65.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-watchdog`, priority: 65 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon-scanner-journal`, priority: 63.6 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon-scanner-shared`, priority: 63.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}scanner-zodfree-journal`, priority: 63.3 },
  { name: `${UNPACKED_CHUNK_PREFIX}scanner-zodfree-shared`, priority: 63.25 },
  { name: `${UNPACKED_CHUNK_PREFIX}scanner-journal`, priority: 63.1 },
  { name: `${UNPACKED_CHUNK_PREFIX}scanner-startup`, priority: 63 },
  // Each `-desktop` half sits above its worker-only half so desktop boot never requires the latter.
  { name: `${UNPACKED_CHUNK_PREFIX}session-scanner-desktop`, priority: 62.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}session-scanner`, priority: 62 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon-zodfree-journal`, priority: 61.6 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon-zodfree-shared`, priority: 61.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-zodfree-journal`, priority: 61.1 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-zodfree`, priority: 61 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli-zod-light-journal`, priority: 60.75 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli-zod-light`, priority: 60.7 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-light-journal`, priority: 60.67 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-light-journal-writer`, priority: 60.64 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-light-startup`, priority: 60.6 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-light`, priority: 60.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon-zod-isolated`, priority: 60.2 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon-startup`, priority: 60 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon-desktop`, priority: 57 },
  { name: TERMINAL_EMULATION_CHUNK, priority: 55.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon`, priority: 55 },
  { name: `${UNPACKED_CHUNK_PREFIX}plugin-host-zod`, priority: 54.97 },
  { name: `${UNPACKED_CHUNK_PREFIX}plugin-host-startup`, priority: 54.95 },
  { name: `${UNPACKED_CHUNK_PREFIX}plugin-host`, priority: 54.9 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli-zod-shared`, priority: 54.85 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli-zod-shared-writer`, priority: 54.8 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli-zod-shared-lazy`, priority: 54.75 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-startup`, priority: 53.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-desktop`, priority: 53.35 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-desktop-reader`, priority: 53.3 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-desktop-writer`, priority: 53.25 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-desktop-lazy`, priority: 53.2 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod`, priority: 53.05 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-reader`, priority: 53 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-writer`, priority: 52.95 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-lazy`, priority: 52.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli-profile-startup`, priority: 50.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli-startup`, priority: 50 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli-workers`, priority: 47 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli-desktop`, priority: 46 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli`, priority: 45 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-startup`, priority: 40 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-desktop`, priority: 37 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers`, priority: 35 },
  { name: 'packed-worker-light', priority: 32 },
  { name: 'packed-worker-extensions', priority: 32 },
  { name: 'packed-worker-watchdog', priority: 31.5 },
  { name: 'packed-worker-stt', priority: 31.2 },
  { name: 'packed-worker-zodfree', priority: 31 },
  { name: 'packed-workers-pdf', priority: 30 },
  { name: 'packed-workers-startup', priority: 28 },
  { name: 'packed-workers-desktop', priority: 26 },
  { name: 'packed-workers', priority: 25 },
  { name: 'packed-backend-bootstrap', priority: 24.8 },
  { name: 'packed-backend-usage', priority: 24.6 },
  { name: 'packed-backend-startup', priority: 24.4 },
  { name: 'packed-backend-ready', priority: 24.2 },
  { name: 'packed-backend', priority: 24 },
  { name: 'packed-backend-deferred', priority: 23.95 },
  { name: 'packed-backend-plugin-startup', priority: 23.92 },
  // Above every lazy domain so none of them is required by it.
  { name: PACKED_BACKEND_AGENT_SESSION_CHUNK, priority: 23.91 },
  { name: PACKED_BACKEND_ORCHESTRATION_DB_CHUNK, priority: 23.905 },
  // Above every lazy domain: in the workspace domain the runner would load every other domain with it.
  { name: PACKED_BACKEND_WORKSPACE_CLEANUP_CHUNK, priority: 23.9025 },
  ...PACKED_BACKEND_LAZY_DOMAIN_CHUNKS.filter(
    (name) => name !== `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}plugins`
  ).map((name, index) => ({
    name,
    // Keep every domain above misc as the list grows.
    priority: 23.9 - index / PACKED_BACKEND_LAZY_DOMAIN_CHUNKS.length
  })),
  { name: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}misc`, priority: 22.5 },
  // Keep plugin chunks below misc so shared helpers never get pulled into plugins and force non-plugin chunks to require them.
  { name: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}plugins`, priority: 22.4 },
  { name: 'packed-backend-runtime', priority: 22 },
  { name: 'main-startup', priority: 20 },
  { name: `${PACKED_LAZY_CHUNK_PREFIX}pre-ready`, priority: 19.9 },
  { name: `${PACKED_LAZY_CHUNK_PREFIX}backend-ready`, priority: 19.8 },
  { name: `${PACKED_LAZY_CHUNK_PREFIX}boot`, priority: 19.5 },
  { name: `${PACKED_LAZY_CHUNK_PREFIX}deferred`, priority: 19.3 },
  { name: `${PACKED_LAZY_CHUNK_PREFIX}plugin-startup`, priority: 19.2 },
  ...MAIN_LAZY_DOMAIN_RULES.filter(
    (rule) =>
      rule.chunk !== `${PACKED_LAZY_CHUNK_PREFIX}plugins` &&
      rule.chunk !== `${PACKED_LAZY_CHUNK_PREFIX}wsl-ipc`
  ).map((rule, index) => ({
    name: rule.chunk,
    priority: 19 - index * 0.5
  })),
  { name: `${PACKED_LAZY_CHUNK_PREFIX}codex-session-backfill`, priority: 9.5 },
  { name: `${PACKED_LAZY_CHUNK_PREFIX}wsl-startup`, priority: 9 },
  { name: `${PACKED_LAZY_CHUNK_PREFIX}wsl-ipc`, priority: 8 },
  { name: `${PACKED_LAZY_CHUNK_PREFIX}renderer-recovery`, priority: 7 },
  { name: `${PACKED_LAZY_CHUNK_PREFIX}misc`, priority: 6 },
  { name: `${PACKED_LAZY_CHUNK_PREFIX}plugin-catalog`, priority: 5.5 },
  { name: `${PACKED_LAZY_CHUNK_PREFIX}plugins`, priority: 5 }
]

// Larger Zod-using SQLite workers isolated from CLI/daemon startup bundles while sharing `node-zod`.
export const ZOD_ISOLATED_WORKER_ENTRY_NAMES = [
  'journal-sql-worker-entry',
  'journal-sql-reader-entry'
] as const

export type MainChunkModule = Pick<
  Rollup.ModuleInfo,
  'isEntry' | 'importedIds' | 'dynamicallyImportedIds' | 'importers'
>

export function collectReachableModules(
  startIds: Iterable<string>,
  getModuleInfo: (id: string) => MainChunkModule | null,
  includeDynamic: boolean
): Set<string> {
  const visited = new Set<string>()
  const stack = [...startIds]
  while (stack.length > 0) {
    const id = stack.pop()!
    const info = visited.has(id) ? null : getModuleInfo(id)
    if (!info) {
      continue
    }
    visited.add(id)
    const deps =
      includeDynamic && info.dynamicallyImportedIds.length > 0
        ? [...info.importedIds, ...info.dynamicallyImportedIds]
        : info.importedIds
    for (const dep of deps) {
      if (!visited.has(dep)) {
        stack.push(dep)
      }
    }
  }
  return visited
}
