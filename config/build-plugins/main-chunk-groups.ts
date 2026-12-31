import { resolve } from 'node:path'
import type { Plugin, Rollup } from 'vite'
import { SUPPORTED_UI_LOCALES } from '../../src/shared/i18n/ui-locale'
import { isDaemonHostEntry } from './built-main-entry-isolation'
import { CLI_MAIN_ENTRY_NAMES } from './cli-main-entry-names'
import { maxUnpackedMainChunks } from './main-chunk-budget.json'
import { MAIN_BUILD_ENTRY_POINTS } from './main-build-entry-points'
import { classifyMainBuildModule, type MainChunkGraphSets } from './main-chunk-classification'
import {
  partitionLazyProviderAdapterChunks,
  PROVIDER_ADAPTER_LAZY_CHUNKS
} from './main-chunk-provider-adapters'
import {
  AGENT_SESSION_STARTUP_RPC_ROOT_SUFFIXES,
  ORCHESTRATION_DB_ROOT_SUFFIXES,
  WORKSPACE_CLEANUP_RUNNER_ROOT_SUFFIXES,
  TERMINAL_EMULATION_ROOT_SUFFIXES,
  BACKEND_READY_BOOT_ROOT_SUFFIXES,
  DESKTOP_BOOT_ROOT_SUFFIXES,
  DESKTOP_DEFERRED_STARTUP_ROOT_SUFFIXES,
  PLUGIN_CATALOG_ROOT_SUFFIXES,
  PLUGIN_STARTUP_ROOT_SUFFIXES,
  PRE_READY_LEAF_ROOT_SUFFIXES
} from './main-chunk-classification-rules'
import {
  collectReachableModules,
  LIGHTWEIGHT_CORE_ENTRY_NAMES,
  LIGHTWEIGHT_WORKER_ENTRY_NAMES,
  MAIN_CHUNK_TIERS,
  MAIN_LAZY_DOMAIN_RULES,
  type MainChunkModule,
  normalizeModulePath,
  PACKED_BACKEND_LAZY_CHUNK_PREFIX,
  PACKED_BACKEND_LAZY_DOMAIN_CHUNKS,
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
  PACKED_BACKEND_LAZY_CHUNK_PREFIX,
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

// +4 for the daemon/session-scanner/workers-zod/workers `-desktop` halves that keep worker-only code off idle boot, +1 daemon-emulation, +1 worker-login-shell, +1 worker-zodfree-shared, +1 worker-zodfree-lazy.
export const MAX_UNPACKED_MAIN_CHUNKS = maxUnpackedMainChunks
export const MAX_PRE_WHEN_READY_CHUNKS = 27
// One packed catalog per non-English language. English uses caller fallbacks.
const LAZY_CATALOG_COUNT = SUPPORTED_UI_LOCALES.filter((locale) => locale !== 'en').length
// Allow packed lazy domain chunks (main-only + shared backend) + per-provider agent adapter chunks alongside the fixed main chunks.
export const MAX_TOTAL_MAIN_CHUNKS =
  61 +
  MAIN_LAZY_DOMAIN_RULES.length +
  PACKED_BACKEND_LAZY_DOMAIN_CHUNKS.length +
  PROVIDER_ADAPTER_LAZY_CHUNKS.length +
  LAZY_CATALOG_COUNT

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
      const allModuleIds = [...this.getModuleIds()]
      const modules = new Map<string, MainChunkModule>()
      const getModuleInfo = (id: string): MainChunkModule | null =>
        modules.get(id) ?? this.getModuleInfo(id)
      const dynamicRoots: string[] = []
      const entryIdByName = new Map<string, string>()
      // Reuse edges across traversals without retaining Rolldown's source text.
      for (const id of allModuleIds) {
        const info = this.getModuleInfo(id)
        if (!info) {
          continue
        }
        const { isEntry, importedIds, dynamicallyImportedIds, importers } = info
        modules.set(id, { isEntry, importedIds, dynamicallyImportedIds, importers })
        dynamicRoots.push(...dynamicallyImportedIds)
        if (!isEntry) {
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
      const nonDaemonIds = new Set<string>()
      for (const [name, entryId] of entryIdByName) {
        // The Electron wrapper and backend-entry run together, never as separate consumers.
        if (name === 'electron-backend-entry') {
          continue
        }
        const daemon = isDaemonHostEntry(name)
        for (const id of collectReachableModules([entryId], getModuleInfo, true)) {
          entryShareCount.set(id, (entryShareCount.get(id) ?? 0) + 1)
          if (!daemon) {
            nonDaemonIds.add(id)
          }
        }
      }
      const dynamicReachableIds = collectReachableModules(dynamicRoots, getModuleInfo, true)

      const reachableFor = (names: Iterable<string>): Set<string> =>
        collectReachableModules(idsFor([...names]), getModuleInfo, true)
      const findModuleBySuffix = (suffix: string): string | undefined =>
        allModuleIds.find((id) => normalizeModulePath(id).endsWith(suffix))
      const staticClosureForSuffixes = (suffixes: readonly string[]): Set<string> =>
        collectReachableModules(
          suffixes.map(findModuleBySuffix).filter((id): id is string => typeof id === 'string'),
          getModuleInfo,
          false
        )

      // Runner modules other code also imports stay in deferred startup, so no other chunk requires the runner's.
      const workspaceCleanupRunnerIds = staticClosureForSuffixes(
        WORKSPACE_CLEANUP_RUNNER_ROOT_SUFFIXES
      )
      const cleanupRootIds = new Set(WORKSPACE_CLEANUP_RUNNER_ROOT_SUFFIXES.map(findModuleBySuffix))
      const sharedCleanupIds = collectReachableModules(
        [...workspaceCleanupRunnerIds].filter(
          (id) =>
            !cleanupRootIds.has(id) &&
            getModuleInfo(id)?.importers.some(
              (importer) => !workspaceCleanupRunnerIds.has(importer)
            )
        ),
        getModuleInfo,
        false
      )

      const cliEntryIds = new Set(idsFor([...CLI_ENTRY_SET]))
      const backendIds = reachableFor(['backend-entry'])
      const usageServiceModuleId = [...backendIds].find((id) =>
        normalizeModulePath(id).endsWith('/src/main/backend/usage-service.ts')
      )

      const sets: MainChunkGraphSets = {
        rawMainStaticIds,
        // Tiny pre-whenReady leaf helpers stay isolated from controller/menu backend-ready chunks.
        mainPreReadyLeafStaticIds: staticClosureForSuffixes(PRE_READY_LEAF_ROOT_SUFFIXES),
        // Backend-owned desktop boot (`ORCA_DESKTOP_CORE_OWNER=backend`) stays separate from main's desktop core.
        mainBackendReadyStaticIds: staticClosureForSuffixes(BACKEND_READY_BOOT_ROOT_SUFFIXES),
        // Normal desktop post-whenReady boot static closure; dynamic imports stay in lazy domain chunks.
        mainBootStaticIds: staticClosureForSuffixes(DESKTOP_BOOT_ROOT_SUFFIXES),
        // Post-first-paint startup maintenance, diagnostics, and push helpers stay off heavy lazy domains.
        mainDeferredStartupStaticIds: new Set([
          ...staticClosureForSuffixes(DESKTOP_DEFERRED_STARTUP_ROOT_SUFFIXES),
          ...sharedCleanupIds
        ]),
        // Core plugin runtime startup stays isolated from marketplace/skills/capture/misc lazy domains.
        mainPluginStartupStaticIds: staticClosureForSuffixes(PLUGIN_STARTUP_ROOT_SUFFIXES),
        mainPluginCatalogStaticIds: staticClosureForSuffixes(PLUGIN_CATALOG_ROOT_SUFFIXES),
        agentSessionStartupRpcIds: staticClosureForSuffixes(
          AGENT_SESSION_STARTUP_RPC_ROOT_SUFFIXES
        ),
        orchestrationDbIds: staticClosureForSuffixes(ORCHESTRATION_DB_ROOT_SUFFIXES),
        workspaceCleanupRunnerIds,
        pluginHostStaticIds: collectReachableModules(
          idsFor(['plugin-host-entry']),
          getModuleInfo,
          false
        ),
        terminalEmulationIds: staticClosureForSuffixes(TERMINAL_EMULATION_ROOT_SUFFIXES),
        workerCoreIds: reachableFor(LIGHTWEIGHT_CORE_ENTRY_NAMES),
        lightweightWorkerIds: reachableFor(LIGHTWEIGHT_WORKER_ENTRY_NAMES),
        pageMetadataParserIds: staticClosureForSuffixes([
          '/src/main/network/page-metadata/head-parser.ts'
        ]),
        watchdogWorkerIds: reachableFor(WATCHDOG_WORKER_ENTRY_NAMES),
        sttWorkerIds: reachableFor(STT_WORKER_ENTRY_NAMES),
        sessionScannerIds: reachableFor(SESSION_SCANNER_WORKER_ENTRY_NAMES),
        zodFreeWorkerIds: reachableFor(ZOD_FREE_WORKER_ENTRY_NAMES),
        codexTrustWorkerIds: reachableFor(['codex-project-trust-worker-entry']),
        zodLightWorkerIds: reachableFor(ZOD_LIGHT_WORKER_ENTRY_NAMES),
        zodIsolatedWorkerIds: reachableFor(ZOD_ISOLATED_WORKER_ENTRY_NAMES),
        zodIsolatedStaticIds: collectReachableModules(
          idsFor(ZOD_ISOLATED_WORKER_ENTRY_NAMES),
          getModuleInfo,
          false
        ),
        journalContinuationTranscriptIds: staticClosureForSuffixes([
          '/src/main/native-chat/conversation-context/agent-session-continuation-transcript.ts',
          '/src/main/native-chat/agent-session-journal/items/continued-outside-record-id.ts',
          '/src/shared/native-chat/find/native-chat-find-match-count.ts'
        ]),
        daemonIds: reachableFor(['daemon-entry']),
        nonDaemonIds,
        cliIds: reachableFor(CLI_ENTRY_SET),
        // Budgeted CLI entry: its startup modules get their own chunk, not all of CLI startup.
        profileIndexIds: reachableFor(['orca-profiles/profile-index-store']),
        unpackedWorkerIds: reachableFor(
          UNPACKED_MAIN_WORKER_ENTRY_NAMES.filter((name) => name !== 'daemon-entry')
        ),
        packedWorkerIds: reachableFor(PACKED_WORKER_ENTRY_NAMES),
        nonUsagePackedWorkerIds: reachableFor(
          PACKED_WORKER_ENTRY_NAMES.filter((name) => name !== 'usage-scan-worker-entry')
        ),
        backendIds,
        backendStaticIds: collectReachableModules(idsFor(['backend-entry']), getModuleInfo, false),
        backendUsageIds: usageServiceModuleId
          ? collectReachableModules([usageServiceModuleId], getModuleInfo, true)
          : new Set<string>()
      }

      const browserRoots: string[] = []
      for (const id of allModuleIds) {
        const info = getModuleInfo(id)
        // Keep non-CLI entries in their own entry files; shared CLI entries stay behind facades.
        if (!info || (info.isEntry && !cliEntryIds.has(id))) {
          continue
        }
        const sharedCount = entryShareCount.get(id) ?? 0
        if (sharedCount <= 1 && !dynamicReachableIds.has(id)) {
          continue
        }
        // Preserve the per-language dynamic imports in main-i18n.
        if (isMainLocaleCatalog(id)) {
          continue
        }
        const chunk = classifyMainBuildModule(id, sharedCount, sets)
        chunkNameByModuleId.set(id, chunk)
        if (chunk === 'main-lazy-browser') {
          browserRoots.push(id)
        }
      }

      // Keep shared helpers off unrelated lazy domains without pulling Electron into the backend.
      for (const id of collectReachableModules(browserRoots, getModuleInfo, false)) {
        const chunk = chunkNameByModuleId.get(id)
        if (chunk?.startsWith(PACKED_BACKEND_LAZY_CHUNK_PREFIX)) {
          chunkNameByModuleId.set(id, 'packed-backend-lazy-browser-shared')
        }
      }

      // Isolate per-provider structured session adapters so opening a chat loads only its own provider.
      partitionLazyProviderAdapterChunks(allModuleIds, getModuleInfo, chunkNameByModuleId)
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
