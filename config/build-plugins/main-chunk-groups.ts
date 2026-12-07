import { resolve } from 'node:path'
import type { Plugin, Rollup } from 'vite'
import { CLI_MAIN_ENTRY_NAMES } from './cli-main-entry-names'
import { MAIN_BUILD_ENTRY_POINTS } from './main-build-entry-points'
import { GUARDED_ENTRY_NAMES } from './plain-node-entry-guard'

export const UNPACKED_CHUNK_PREFIX = 'node-'
export const PACKED_LAZY_CHUNK_PREFIX = 'main-lazy-'

export const MAX_UNPACKED_MAIN_CHUNKS = 13
export const MAX_PRE_WHEN_READY_CHUNKS = 12
export const MAX_TOTAL_MAIN_CHUNKS = 32

// Explicit non-CLI entries unpacked in config/electron-builder.config.cjs.
export const UNPACKED_MAIN_WORKER_ENTRY_NAMES = [
  'daemon-entry',
  'daemon-relay-entry',
  'session-scanner-service-entry',
  'wsl-transcript-fs-process-entry',
  'foreign-sqlite-reader-entry',
  'agent-identity-worker-entry',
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

const UNPACKED_ENTRY_SET = new Set<string>(UNPACKED_MAIN_ENTRY_NAMES)
const CLI_ENTRY_SET = new Set<string>(CLI_MAIN_ENTRY_NAMES)
const PACKED_GUARDED_ENTRY_NAMES = GUARDED_ENTRY_NAMES.filter(
  (name) => !UNPACKED_ENTRY_SET.has(name)
)

const MAIN_LAZY_DOMAIN_RULES: readonly { chunk: string; pattern: RegExp }[] = [
  { chunk: `${PACKED_LAZY_CHUNK_PREFIX}pdf`, pattern: /\/node_modules\/pdfjs-dist\// },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}agents`,
    pattern:
      /\/src\/(?:main|shared)\/(?:native-chat|claude|claude-accounts|codex|antigravity|copilot|cursor|droid|grok|hermes|opencode|pi|agent-session|agent-accounts|agent-hooks|agent-launch|agent-status)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}bots`,
    pattern: /\/src\/(?:main|shared)\/(?:bots|automations|orchestration|runtime\/orchestration)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}integrations`,
    pattern:
      /\/src\/(?:main|shared)\/(?:linear|jira|github|gitlab|google|slack|mcp-servers|connectors)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}browser`,
    pattern: /\/src\/(?:main|shared)\/(?:browser|computer)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}plugins`,
    pattern: /\/src\/(?:main|shared)\/(?:plugins|skills)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}vault-usage`,
    pattern: /\/src\/(?:main|shared)\/(?:ai-vault|ai-vault-search|usage|speech|rate-limits)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}remote`,
    pattern:
      /\/src\/(?:main|shared)\/(?:ssh|wsl|orcad|managed-server|remote-runtime|mobile|ports|serve)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}workspace`,
    pattern:
      /\/src\/(?:main|shared)\/(?:ipc|git|filesystem|workspaces|worktree|worktrees|source-control|repos|projects)\//
  }
]

// Tiny pure-Node worker and hot CLI entries kept in a minimal core chunk so neither
// short-lived workers nor ordinary CLI connections load large CLI/daemon startup bundles.
export const LIGHTWEIGHT_CORE_ENTRY_NAMES = [
  'command-path-directory-worker-entry',
  'daemon/endpoint/publication/daemon-socket-endpoint-path',
  'backend/node-service-environment',
  'worker-threads/worker-send-ledger',
  'worker-threads/worker-thread-entry-path',
  'worker-threads/worker-thread-spawn'
] as const

export const LIGHTWEIGHT_WORKER_ENTRY_NAMES = [
  ...LIGHTWEIGHT_CORE_ENTRY_NAMES,
  'warp-theme-parser-worker',
  'port-scan-command-worker-entry',
  'workspace-space-scan-worker-entry',
  'worktree-stat-worker-entry',
  'worker-thread-child-process-entry',
  'utility-worker-host-entry'
] as const

// Isolate session-scanner and session-search workers from mega CLI/daemon/worker startup bundles
// so each V8 isolate loads only transcript/search code instead of ~4.5 MB of unrelated modules.
export const SESSION_SCANNER_WORKER_ENTRY_NAMES = [
  'session-scanner-service-entry',
  'session-search-worker-entry'
] as const

export const JOURNAL_READER_ENTRY_NAMES = ['journal-sql-reader-entry'] as const

// Priority-ordered downward-closed chunk tiers so Rolldown's default recursive dependency
// inclusion preserves every isolation boundary alongside preserveEntrySignatures: 'exports-only'.
const CHUNK_TIERS: readonly { name: string; priority: number }[] = [
  { name: `${UNPACKED_CHUNK_PREFIX}worker-core`, priority: 68 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-daemon`, priority: 66 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-shared`, priority: 64 },
  { name: `${UNPACKED_CHUNK_PREFIX}scanner-startup`, priority: 63 },
  { name: `${UNPACKED_CHUNK_PREFIX}session-scanner`, priority: 62 },
  { name: `${UNPACKED_CHUNK_PREFIX}journal-reader`, priority: 61 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon-startup`, priority: 60 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon`, priority: 55 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli-startup`, priority: 50 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli`, priority: 45 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-startup`, priority: 40 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers`, priority: 35 },
  { name: 'packed-worker-light', priority: 32 },
  { name: 'packed-workers-pdf', priority: 30 },
  { name: 'packed-workers-startup', priority: 28 },
  { name: 'packed-workers', priority: 25 },
  { name: 'main-startup', priority: 20 },
  ...MAIN_LAZY_DOMAIN_RULES.map((rule, index) => ({
    name: rule.chunk,
    priority: 19 - index
  })),
  { name: `${PACKED_LAZY_CHUNK_PREFIX}misc`, priority: 5 }
]

function normalizeModulePath(id: string): string {
  return id.replaceAll('\\', '/')
}

function classifyMainLazyChunk(id: string): string {
  const normalized = normalizeModulePath(id)
  for (const rule of MAIN_LAZY_DOMAIN_RULES) {
    if (rule.pattern.test(normalized)) {
      return rule.chunk
    }
  }
  return `${PACKED_LAZY_CHUNK_PREFIX}misc`
}

type ModuleInfoLookup = (id: string) => Rollup.ModuleInfo | null

function collectReachableModules(
  startIds: Iterable<string>,
  getModuleInfo: ModuleInfoLookup,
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
    const deps = includeDynamic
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

export type MainChunkGrouping = {
  plugin: Plugin
  codeSplitting: {
    groups: { name: string; priority: number; test: (id: string) => boolean }[]
  }
  chunkFileNames: (chunkInfo: Rollup.PreRenderedChunk) => string
}

/**
 * Classifies main-build modules in buildEnd so desktop main ships as a handful of coarse chunks
 * inside app.asar while unpacked plain-Node/CLI/daemon entries keep isolated `chunks/node-*.js`
 * closures without pulling Electron or unmirrored daemon externals into guarded graphs.
 */
export function createMainChunkGrouping(): MainChunkGrouping {
  const chunkNameByModuleId = new Map<string, string>()

  const plugin: Plugin = {
    name: 'orca-main-chunk-groups',
    buildEnd() {
      chunkNameByModuleId.clear()
      const getModuleInfo: ModuleInfoLookup = (id) => this.getModuleInfo(id)

      const entryIdByName = new Map<string, string>()
      for (const id of this.getModuleIds()) {
        const info = getModuleInfo(id)
        if (!info?.isEntry) {
          continue
        }
        const resolvedId = resolve(id)
        for (const [entryName, entryPath] of Object.entries(MAIN_BUILD_ENTRY_POINTS)) {
          if (resolvedId === entryPath) {
            entryIdByName.set(entryName, id)
          }
        }
      }

      const idsFor = (names: readonly string[]): string[] =>
        names
          .map((name) => entryIdByName.get(name))
          .filter((id): id is string => typeof id === 'string')

      const indexId = entryIdByName.get('index')
      const rawMainStaticIds = indexId
        ? collectReachableModules([indexId], getModuleInfo, false)
        : new Set<string>()

      // Track entry share count and dynamic reachability so single-entry static-only modules
      // stay inlined inside their own entry instead of inflating shared chunks.
      const entryShareCount = new Map<string, number>()
      const dynamicReachableIds = new Set<string>()
      for (const entryId of entryIdByName.values()) {
        const reachable = collectReachableModules([entryId], getModuleInfo, true)
        for (const id of reachable) {
          entryShareCount.set(id, (entryShareCount.get(id) ?? 0) + 1)
        }
      }
      const dynamicRoots: string[] = []
      for (const id of this.getModuleIds()) {
        const info = getModuleInfo(id)
        if (!info) {
          continue
        }
        for (const dep of info.dynamicallyImportedIds) {
          dynamicRoots.push(dep)
        }
      }
      for (const id of collectReachableModules(dynamicRoots, getModuleInfo, true)) {
        dynamicReachableIds.add(id)
      }

      const reachableFor = (names: Iterable<string>): Set<string> =>
        collectReachableModules(idsFor([...names]), getModuleInfo, true)
      const cliEntryIds = new Set(idsFor([...CLI_ENTRY_SET]))
      const workerCoreIds = reachableFor(LIGHTWEIGHT_CORE_ENTRY_NAMES)
      const lightweightWorkerIds = reachableFor(LIGHTWEIGHT_WORKER_ENTRY_NAMES)
      const sessionScannerIds = reachableFor(SESSION_SCANNER_WORKER_ENTRY_NAMES)
      const journalReaderIds = reachableFor(JOURNAL_READER_ENTRY_NAMES)
      const daemonIds = reachableFor(['daemon-entry'])
      const cliIds = reachableFor(CLI_ENTRY_SET)
      const unpackedWorkerIds = reachableFor(
        UNPACKED_MAIN_WORKER_ENTRY_NAMES.filter((name) => name !== 'daemon-entry')
      )
      const packedGuardedIds = reachableFor(PACKED_GUARDED_ENTRY_NAMES)

      for (const id of this.getModuleIds()) {
        const info = getModuleInfo(id)
        // Keep non-CLI entries in their own entry files; shared CLI entries stay behind facades.
        if (!info || (info.isEntry && !cliEntryIds.has(id))) {
          continue
        }
        const sharedCount = entryShareCount.get(id) ?? 0
        if (sharedCount <= 1 && !dynamicReachableIds.has(id)) {
          continue
        }
        const isMainStatic = rawMainStaticIds.has(id)
        const startupSuffix = isMainStatic ? '-startup' : ''

        if (workerCoreIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}worker-core`)
        } else if (lightweightWorkerIds.has(id) && daemonIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}worker-daemon`)
        } else if (lightweightWorkerIds.has(id) && (cliIds.has(id) || unpackedWorkerIds.has(id))) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}worker-shared`)
        } else if (sessionScannerIds.has(id)) {
          chunkNameByModuleId.set(
            id,
            isMainStatic
              ? `${UNPACKED_CHUNK_PREFIX}scanner-startup`
              : `${UNPACKED_CHUNK_PREFIX}session-scanner`
          )
        } else if (journalReaderIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}journal-reader`)
        } else if (daemonIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}daemon${startupSuffix}`)
        } else if (cliIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}cli${startupSuffix}`)
        } else if (unpackedWorkerIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}workers${startupSuffix}`)
        } else if (lightweightWorkerIds.has(id)) {
          chunkNameByModuleId.set(id, 'packed-worker-light')
        } else if (packedGuardedIds.has(id)) {
          if (normalizeModulePath(id).includes('/node_modules/pdfjs-dist/')) {
            chunkNameByModuleId.set(id, 'packed-workers-pdf')
          } else {
            chunkNameByModuleId.set(id, isMainStatic ? 'packed-workers-startup' : 'packed-workers')
          }
        } else if (isMainStatic) {
          chunkNameByModuleId.set(id, 'main-startup')
        } else {
          chunkNameByModuleId.set(id, classifyMainLazyChunk(id))
        }
      }
    }
  }

  return {
    plugin,
    codeSplitting: {
      groups: CHUNK_TIERS.map(({ name, priority }) => ({
        name,
        priority,
        test: (id: string) => chunkNameByModuleId.get(id) === name
      }))
    },
    chunkFileNames: (chunkInfo) => {
      if (chunkInfo.name === 'rolldown-runtime') {
        return `chunks/${UNPACKED_CHUNK_PREFIX}rolldown-runtime-[hash].js`
      }
      return 'chunks/[name]-[hash].js'
    }
  }
}
