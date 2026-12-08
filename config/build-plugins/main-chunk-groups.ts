import { resolve } from 'node:path'
import type { Plugin, Rollup } from 'vite'
import { CLI_MAIN_ENTRY_NAMES } from './cli-main-entry-names'
import { MAIN_BUILD_ENTRY_POINTS } from './main-build-entry-points'
import {
  LIGHTWEIGHT_CORE_ENTRY_NAMES,
  LIGHTWEIGHT_WORKER_ENTRY_NAMES,
  MAIN_LAZY_DOMAIN_RULES,
  PACKED_LAZY_CHUNK_PREFIX,
  SESSION_SCANNER_WORKER_ENTRY_NAMES,
  UNPACKED_MAIN_ENTRY_NAMES,
  UNPACKED_MAIN_WORKER_ENTRY_NAMES,
  ZOD_FREE_WORKER_ENTRY_NAMES,
  ZOD_ISOLATED_WORKER_ENTRY_NAMES,
  ZOD_LIGHT_WORKER_ENTRY_NAMES
} from './main-chunk-entry-groups'
import { GUARDED_ENTRY_NAMES } from './plain-node-entry-guard'

export {
  LIGHTWEIGHT_CORE_ENTRY_NAMES,
  LIGHTWEIGHT_WORKER_ENTRY_NAMES,
  PACKED_LAZY_CHUNK_PREFIX,
  SESSION_SCANNER_WORKER_ENTRY_NAMES,
  UNPACKED_MAIN_ENTRY_NAMES,
  UNPACKED_MAIN_WORKER_ENTRY_NAMES,
  ZOD_FREE_WORKER_ENTRY_NAMES,
  ZOD_ISOLATED_WORKER_ENTRY_NAMES,
  ZOD_LIGHT_WORKER_ENTRY_NAMES
}

export const UNPACKED_CHUNK_PREFIX = 'node-'

export const MAX_UNPACKED_MAIN_CHUNKS = 20
export const MAX_PRE_WHEN_READY_CHUNKS = 17
export const MAX_TOTAL_MAIN_CHUNKS = 35

const UNPACKED_ENTRY_SET = new Set<string>(UNPACKED_MAIN_ENTRY_NAMES)
const CLI_ENTRY_SET = new Set<string>(CLI_MAIN_ENTRY_NAMES)
const PACKED_GUARDED_ENTRY_NAMES = GUARDED_ENTRY_NAMES.filter(
  (name) => !UNPACKED_ENTRY_SET.has(name)
)

// Priority-ordered downward-closed chunk tiers so Rolldown's default recursive dependency
// inclusion preserves every isolation boundary alongside preserveEntrySignatures: 'exports-only'.
const CHUNK_TIERS: readonly { name: string; priority: number }[] = [
  { name: `${UNPACKED_CHUNK_PREFIX}worker-core`, priority: 68 },
  { name: `${UNPACKED_CHUNK_PREFIX}zod`, priority: 67 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-daemon`, priority: 66 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-shared`, priority: 64 },
  { name: `${UNPACKED_CHUNK_PREFIX}scanner-startup`, priority: 63 },
  { name: `${UNPACKED_CHUNK_PREFIX}session-scanner`, priority: 62 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-zodfree`, priority: 61 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon-startup`, priority: 60 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon`, priority: 55 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli-zod-shared`, priority: 54.8 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-light-startup`, priority: 54.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-light`, priority: 54 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-startup`, priority: 53.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod`, priority: 53 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-lazy`, priority: 52.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli-startup`, priority: 50 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli`, priority: 45 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-startup`, priority: 40 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers`, priority: 35 },
  { name: 'packed-worker-light', priority: 32 },
  { name: 'packed-worker-zodfree', priority: 31 },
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
      const zodFreeWorkerIds = reachableFor(ZOD_FREE_WORKER_ENTRY_NAMES)
      const zodLightWorkerIds = reachableFor(ZOD_LIGHT_WORKER_ENTRY_NAMES)
      const zodIsolatedWorkerIds = reachableFor(ZOD_ISOLATED_WORKER_ENTRY_NAMES)
      const zodIsolatedStaticIds = collectReachableModules(
        idsFor(ZOD_ISOLATED_WORKER_ENTRY_NAMES),
        getModuleInfo,
        false
      )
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

        const normalizedId = normalizeModulePath(id)
        if (
          workerCoreIds.has(id) ||
          normalizedId.endsWith('/src/main/diagnostics/main-blocking-call-slot.ts') ||
          normalizedId.endsWith('/src/main/diagnostics/main-sync-calls.ts')
        ) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}worker-core`)
        } else if (normalizedId.includes('/node_modules/zod/')) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}zod`)
        } else if (lightweightWorkerIds.has(id) && daemonIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}worker-daemon`)
        } else if (
          lightweightWorkerIds.has(id) &&
          (cliIds.has(id) ||
            unpackedWorkerIds.has(id) ||
            sessionScannerIds.has(id) ||
            zodFreeWorkerIds.has(id) ||
            zodLightWorkerIds.has(id) ||
            zodIsolatedWorkerIds.has(id))
        ) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}worker-shared`)
        } else if (sessionScannerIds.has(id)) {
          chunkNameByModuleId.set(
            id,
            isMainStatic
              ? `${UNPACKED_CHUNK_PREFIX}scanner-startup`
              : `${UNPACKED_CHUNK_PREFIX}session-scanner`
          )
        } else if (
          zodFreeWorkerIds.has(id) &&
          (daemonIds.has(id) || cliIds.has(id) || unpackedWorkerIds.has(id))
        ) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}worker-zodfree`)
        } else if (daemonIds.has(id)) {
          chunkNameByModuleId.set(
            id,
            isMainStatic
              ? `${UNPACKED_CHUNK_PREFIX}daemon-startup`
              : `${UNPACKED_CHUNK_PREFIX}daemon`
          )
        } else if (cliIds.has(id) && (zodLightWorkerIds.has(id) || zodIsolatedWorkerIds.has(id))) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}cli-zod-shared`)
        } else if (zodLightWorkerIds.has(id)) {
          chunkNameByModuleId.set(
            id,
            isMainStatic
              ? `${UNPACKED_CHUNK_PREFIX}workers-zod-light-startup`
              : `${UNPACKED_CHUNK_PREFIX}workers-zod-light`
          )
        } else if (zodIsolatedWorkerIds.has(id)) {
          chunkNameByModuleId.set(
            id,
            isMainStatic
              ? `${UNPACKED_CHUNK_PREFIX}workers-zod-startup`
              : zodIsolatedStaticIds.has(id)
                ? `${UNPACKED_CHUNK_PREFIX}workers-zod`
                : `${UNPACKED_CHUNK_PREFIX}workers-zod-lazy`
          )
        } else if (cliIds.has(id)) {
          chunkNameByModuleId.set(
            id,
            isMainStatic ? `${UNPACKED_CHUNK_PREFIX}cli-startup` : `${UNPACKED_CHUNK_PREFIX}cli`
          )
        } else if (unpackedWorkerIds.has(id)) {
          chunkNameByModuleId.set(
            id,
            isMainStatic
              ? `${UNPACKED_CHUNK_PREFIX}workers-startup`
              : `${UNPACKED_CHUNK_PREFIX}workers`
          )
        } else if (lightweightWorkerIds.has(id)) {
          chunkNameByModuleId.set(id, 'packed-worker-light')
        } else if (zodFreeWorkerIds.has(id)) {
          chunkNameByModuleId.set(id, 'packed-worker-zodfree')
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
