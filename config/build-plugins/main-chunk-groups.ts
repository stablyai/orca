import { resolve } from 'node:path'
import type { Plugin, Rollup } from 'vite'
import { SUPPORTED_UI_LOCALES } from '../../src/shared/i18n/ui-locale'
import { CLI_MAIN_ENTRY_NAMES } from './cli-main-entry-names'
import { MAIN_BUILD_ENTRY_POINTS } from './main-build-entry-points'
import {
  classifyMainLazyChunk,
  collectReachableModules,
  LIGHTWEIGHT_CORE_ENTRY_NAMES,
  LIGHTWEIGHT_WORKER_ENTRY_NAMES,
  MAIN_CHUNK_TIERS,
  MAIN_LAZY_DOMAIN_RULES,
  type ModuleInfoLookup,
  normalizeModulePath,
  PACKED_LAZY_CHUNK_PREFIX,
  SESSION_SCANNER_WORKER_ENTRY_NAMES,
  STT_WORKER_ENTRY_NAMES,
  UNPACKED_CHUNK_PREFIX,
  UNPACKED_MAIN_ENTRY_NAMES,
  UNPACKED_MAIN_WORKER_ENTRY_NAMES,
  WATCHDOG_WORKER_ENTRY_NAMES,
  ZOD_FREE_WORKER_ENTRY_NAMES,
  ZOD_ISOLATED_WORKER_ENTRY_NAMES,
  ZOD_LIGHT_WORKER_ENTRY_NAMES
} from './main-chunk-entry-groups'
import { isMainLocaleCatalog } from './main-locale-subset'
import { GUARDED_ENTRY_NAMES } from './plain-node-entry-guard'

export {
  LIGHTWEIGHT_CORE_ENTRY_NAMES,
  LIGHTWEIGHT_WORKER_ENTRY_NAMES,
  PACKED_LAZY_CHUNK_PREFIX,
  SESSION_SCANNER_WORKER_ENTRY_NAMES,
  UNPACKED_CHUNK_PREFIX,
  UNPACKED_MAIN_ENTRY_NAMES,
  UNPACKED_MAIN_WORKER_ENTRY_NAMES,
  WATCHDOG_WORKER_ENTRY_NAMES,
  ZOD_FREE_WORKER_ENTRY_NAMES,
  ZOD_ISOLATED_WORKER_ENTRY_NAMES,
  ZOD_LIGHT_WORKER_ENTRY_NAMES
}

export const MAX_UNPACKED_MAIN_CHUNKS = 28
export const MAX_PRE_WHEN_READY_CHUNKS = 27
// One packed catalog per non-English language. English uses caller fallbacks.
const LAZY_CATALOG_COUNT = SUPPORTED_UI_LOCALES.filter((locale) => locale !== 'en').length
// Allow one packed chunk per lazy domain alongside the fixed main chunks.
export const MAX_TOTAL_MAIN_CHUNKS = 41 + MAIN_LAZY_DOMAIN_RULES.length + LAZY_CATALOG_COUNT

const UNPACKED_ENTRY_SET = new Set<string>(UNPACKED_MAIN_ENTRY_NAMES)
const CLI_ENTRY_SET = new Set<string>(CLI_MAIN_ENTRY_NAMES)
const PACKED_WORKER_ENTRY_NAMES = GUARDED_ENTRY_NAMES.filter(
  (name) => !UNPACKED_ENTRY_SET.has(name) && name !== 'backend-entry'
)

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
      const watchdogWorkerIds = reachableFor(WATCHDOG_WORKER_ENTRY_NAMES)
      const sttWorkerIds = reachableFor(STT_WORKER_ENTRY_NAMES)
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
      // Budgeted CLI entry: its startup modules get their own chunk, not all of CLI startup.
      const profileIndexIds = reachableFor(['orca-profiles/profile-index-store'])
      const unpackedWorkerIds = reachableFor(
        UNPACKED_MAIN_WORKER_ENTRY_NAMES.filter((name) => name !== 'daemon-entry')
      )
      const packedWorkerIds = reachableFor(PACKED_WORKER_ENTRY_NAMES)
      const backendIds = reachableFor(['backend-entry'])
      const backendStaticIds = collectReachableModules(
        idsFor(['backend-entry']),
        getModuleInfo,
        false
      )
      const usageServiceModuleId = [...backendIds].find((id) =>
        normalizeModulePath(id).endsWith('/src/main/backend/usage-service.ts')
      )
      const backendUsageIds = usageServiceModuleId
        ? collectReachableModules([usageServiceModuleId], getModuleInfo, true)
        : new Set<string>()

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

        // Preserve the per-language dynamic imports in main-i18n.
        if (isMainLocaleCatalog(id)) {
          continue
        }
        const normalizedId = normalizeModulePath(id)
        if (
          workerCoreIds.has(id) ||
          normalizedId.endsWith('/src/main/diagnostics/main-blocking-call-slot.ts') ||
          normalizedId.endsWith('/src/main/diagnostics/main-sync-calls.ts')
        ) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}worker-core`)
        } else if (
          normalizedId.includes('/node_modules/zod/') ||
          normalizedId.endsWith('/src/shared/schema/lazy-zod-schema.ts')
        ) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}zod`)
        } else if (lightweightWorkerIds.has(id) && daemonIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}worker-daemon`)
        } else if (
          watchdogWorkerIds.has(id) &&
          (daemonIds.has(id) ||
            cliIds.has(id) ||
            unpackedWorkerIds.has(id) ||
            sessionScannerIds.has(id) ||
            zodFreeWorkerIds.has(id) ||
            zodLightWorkerIds.has(id) ||
            zodIsolatedWorkerIds.has(id))
        ) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}worker-watchdog`)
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
        } else if (sessionScannerIds.has(id) && daemonIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}daemon-scanner-shared`)
        } else if (sessionScannerIds.has(id) && zodFreeWorkerIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}scanner-zodfree-shared`)
        } else if (sessionScannerIds.has(id)) {
          chunkNameByModuleId.set(
            id,
            isMainStatic
              ? `${UNPACKED_CHUNK_PREFIX}scanner-startup`
              : `${UNPACKED_CHUNK_PREFIX}session-scanner`
          )
        } else if (zodFreeWorkerIds.has(id) && daemonIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}daemon-zodfree-shared`)
        } else if (zodFreeWorkerIds.has(id) && (cliIds.has(id) || unpackedWorkerIds.has(id))) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}worker-zodfree`)
        } else if (zodLightWorkerIds.has(id) && daemonIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}daemon-zod-light`)
        } else if (zodLightWorkerIds.has(id) && cliIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}cli-zod-light`)
        } else if (zodLightWorkerIds.has(id)) {
          chunkNameByModuleId.set(
            id,
            isMainStatic
              ? `${UNPACKED_CHUNK_PREFIX}workers-zod-light-startup`
              : `${UNPACKED_CHUNK_PREFIX}workers-zod-light`
          )
        } else if (daemonIds.has(id) && zodIsolatedWorkerIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}daemon-zod-isolated`)
        } else if (daemonIds.has(id)) {
          chunkNameByModuleId.set(
            id,
            isMainStatic
              ? `${UNPACKED_CHUNK_PREFIX}daemon-startup`
              : `${UNPACKED_CHUNK_PREFIX}daemon`
          )
        } else if (cliIds.has(id) && zodIsolatedWorkerIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}cli-zod-shared`)
        } else if (zodIsolatedWorkerIds.has(id)) {
          chunkNameByModuleId.set(
            id,
            isMainStatic
              ? `${UNPACKED_CHUNK_PREFIX}workers-zod-startup`
              : zodIsolatedStaticIds.has(id)
                ? `${UNPACKED_CHUNK_PREFIX}workers-zod`
                : `${UNPACKED_CHUNK_PREFIX}workers-zod-lazy`
          )
        } else if (cliIds.has(id) && isMainStatic && profileIndexIds.has(id)) {
          chunkNameByModuleId.set(id, `${UNPACKED_CHUNK_PREFIX}cli-profile-startup`)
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
        } else if (watchdogWorkerIds.has(id)) {
          chunkNameByModuleId.set(id, 'packed-worker-watchdog')
        } else if (sttWorkerIds.has(id)) {
          chunkNameByModuleId.set(id, 'packed-worker-stt')
        } else if (zodFreeWorkerIds.has(id)) {
          chunkNameByModuleId.set(id, 'packed-worker-zodfree')
        } else if (packedWorkerIds.has(id)) {
          if (normalizeModulePath(id).includes('/node_modules/pdfjs-dist/')) {
            chunkNameByModuleId.set(id, 'packed-workers-pdf')
          } else {
            chunkNameByModuleId.set(id, isMainStatic ? 'packed-workers-startup' : 'packed-workers')
          }
        } else if (backendIds.has(id)) {
          chunkNameByModuleId.set(
            id,
            backendStaticIds.has(id)
              ? 'packed-backend-bootstrap'
              : backendUsageIds.has(id)
                ? 'packed-backend-usage'
                : isMainStatic
                  ? 'packed-backend-startup'
                  : sharedCount === 1
                    ? 'packed-backend-runtime'
                    : 'packed-backend'
          )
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
      groups: MAIN_CHUNK_TIERS.map(({ name, priority }) => ({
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
