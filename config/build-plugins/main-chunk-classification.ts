import {
  PACKED_BACKEND_AGENT_SESSION_CHUNK,
  PACKED_BACKEND_ORCHESTRATION_DB_CHUNK,
  PACKED_BACKEND_WORKSPACE_CLEANUP_CHUNK,
  TERMINAL_EMULATION_CHUNK
} from './main-chunk-classification-rules'
import {
  classifyMainLazyChunk,
  classifyPackedBackendLazyChunk,
  normalizeModulePath,
  PACKED_LAZY_CHUNK_PREFIX,
  UNPACKED_CHUNK_PREFIX
} from './main-chunk-entry-groups'

export type MainChunkGraphSets = {
  rawMainStaticIds: Set<string>
  mainPreReadyLeafStaticIds: Set<string>
  mainBackendReadyStaticIds: Set<string>
  mainBootStaticIds: Set<string>
  mainDeferredStartupStaticIds: Set<string>
  mainPluginStartupStaticIds: Set<string>
  mainPluginCatalogStaticIds: Set<string>
  agentSessionStartupRpcIds: Set<string>
  orchestrationDbIds: Set<string>
  workspaceCleanupRunnerIds: Set<string>
  pluginHostStaticIds: Set<string>
  terminalEmulationIds: Set<string>
  workerCoreIds: Set<string>
  lightweightWorkerIds: Set<string>
  pageMetadataParserIds: Set<string>
  watchdogWorkerIds: Set<string>
  sttWorkerIds: Set<string>
  sessionScannerIds: Set<string>
  zodFreeWorkerIds: Set<string>
  zodLightWorkerIds: Set<string>
  zodIsolatedWorkerIds: Set<string>
  zodIsolatedStaticIds: Set<string>
  journalReaderStaticIds: Set<string>
  journalReaderAllIds: Set<string>
  journalWriterStaticIds: Set<string>
  daemonIds: Set<string>
  nonDaemonIds: Set<string>
  cliIds: Set<string>
  profileIndexIds: Set<string>
  unpackedWorkerIds: Set<string>
  packedWorkerIds: Set<string>
  backendIds: Set<string>
  backendStaticIds: Set<string>
  backendUsageIds: Set<string>
}

// Jira shares this tiny leaf with the journal worker's lazy markdown; in the boot-loaded desktop half GitHub PR refresh loads no journal chunk.
function isZodIsolatedEagerLeaf(normalizedId: string): boolean {
  return normalizedId.endsWith('/src/shared/text/prose-url-boundary.ts')
}

// Site-cookie detection shares this tiny leaf; in the session-scanner chunk it makes the bots DB worker load all ~245 KB.
function isDaemonScannerLeaf(normalizedId: string): boolean {
  return normalizedId.endsWith('/src/shared/agent-launch/environment/xdg-app-config-directory.ts')
}

// Desktop startup static closures (incl. restored agent-session RPCs): a `-desktop` half never requires its worker-only half.
function isDesktopStartupStatic(id: string, sets: MainChunkGraphSets): boolean {
  return (
    sets.mainBackendReadyStaticIds.has(id) ||
    sets.mainBootStaticIds.has(id) ||
    sets.mainDeferredStartupStaticIds.has(id) ||
    sets.mainPluginStartupStaticIds.has(id) ||
    sets.mainPluginCatalogStaticIds.has(id) ||
    sets.agentSessionStartupRpcIds.has(id)
  )
}

// Splits a chunk into journal-static vs non-journal halves so journal workers skip unrelated code.
function journalSplit(
  id: string,
  sets: MainChunkGraphSets,
  journalChunk: string,
  otherChunk: string
): string {
  return sets.zodIsolatedStaticIds.has(id) ? journalChunk : otherChunk
}

// Keep writer-static modules that the reader's dynamic paths (e.g. Find) also use in the shared reader half
// so first Find never pulls the whole writer-only chunk.
function isJournalReaderChunkMember(id: string, sets: MainChunkGraphSets): boolean {
  return (
    sets.journalReaderStaticIds.has(id) ||
    (sets.journalWriterStaticIds.has(id) && sets.journalReaderAllIds.has(id))
  )
}

// Splits a chunk into reader-static, writer-only-static, and non-journal halves.
function journalRoleSplit(
  id: string,
  sets: MainChunkGraphSets,
  readerChunk: string,
  writerChunk: string,
  otherChunk: string
): string {
  if (isJournalReaderChunkMember(id, sets)) {
    return readerChunk
  }
  return sets.journalWriterStaticIds.has(id) ? writerChunk : otherChunk
}

function classifyZodIsolatedModule(
  id: string,
  normalizedId: string,
  isMainStatic: boolean,
  isDesktopStatic: boolean,
  sets: MainChunkGraphSets
): string {
  if (isMainStatic) {
    return `${UNPACKED_CHUNK_PREFIX}workers-zod-startup`
  }
  const inReader = isJournalReaderChunkMember(id, sets)
  const inWriter = sets.journalWriterStaticIds.has(id)
  const prefix =
    isDesktopStatic || isZodIsolatedEagerLeaf(normalizedId)
      ? `${UNPACKED_CHUNK_PREFIX}workers-zod-desktop`
      : `${UNPACKED_CHUNK_PREFIX}workers-zod`
  if (inReader && inWriter) {
    return prefix
  }
  if (inReader) {
    return `${prefix}-reader`
  }
  if (inWriter) {
    return `${prefix}-writer`
  }
  return `${prefix}-lazy`
}

function classifyScannerAndZodFreeModule(
  id: string,
  normalizedId: string,
  isMainStatic: boolean,
  isDesktopStatic: boolean,
  sets: MainChunkGraphSets
): string | null {
  if (
    sets.sessionScannerIds.has(id) &&
    (sets.daemonIds.has(id) || isDaemonScannerLeaf(normalizedId))
  ) {
    return journalSplit(
      id,
      sets,
      `${UNPACKED_CHUNK_PREFIX}daemon-scanner-journal`,
      `${UNPACKED_CHUNK_PREFIX}daemon-scanner-shared`
    )
  }
  if (sets.sessionScannerIds.has(id) && sets.zodFreeWorkerIds.has(id)) {
    return journalSplit(
      id,
      sets,
      `${UNPACKED_CHUNK_PREFIX}scanner-zodfree-journal`,
      `${UNPACKED_CHUNK_PREFIX}scanner-zodfree-shared`
    )
  }
  if (sets.sessionScannerIds.has(id)) {
    if (sets.zodIsolatedStaticIds.has(id)) {
      return `${UNPACKED_CHUNK_PREFIX}scanner-journal`
    }
    if (isMainStatic) {
      return `${UNPACKED_CHUNK_PREFIX}scanner-startup`
    }
    // One module the SQLite reader worker shares would otherwise load all of session-scanner there.
    return isDesktopStatic || sets.zodLightWorkerIds.has(id)
      ? `${UNPACKED_CHUNK_PREFIX}session-scanner-desktop`
      : `${UNPACKED_CHUNK_PREFIX}session-scanner`
  }
  // The daemon's shared helpers (and backend bootstrap's Zod-free lock deps) stay Zod-free.
  if (
    (sets.daemonIds.has(id) && (sets.zodFreeWorkerIds.has(id) || sets.zodLightWorkerIds.has(id))) ||
    (sets.backendStaticIds.has(id) && sets.zodFreeWorkerIds.has(id))
  ) {
    return journalSplit(
      id,
      sets,
      `${UNPACKED_CHUNK_PREFIX}daemon-zodfree-journal`,
      `${UNPACKED_CHUNK_PREFIX}daemon-zodfree-shared`
    )
  }
  if (sets.zodFreeWorkerIds.has(id) && (sets.cliIds.has(id) || sets.unpackedWorkerIds.has(id))) {
    return journalSplit(
      id,
      sets,
      `${UNPACKED_CHUNK_PREFIX}worker-zodfree-journal`,
      `${UNPACKED_CHUNK_PREFIX}worker-zodfree`
    )
  }
  return null
}

export function classifyMainBuildModule(
  id: string,
  sharedCount: number,
  sets: MainChunkGraphSets
): string {
  const isMainStatic = sets.rawMainStaticIds.has(id)
  const isDesktopStatic = isDesktopStartupStatic(id, sets)
  const normalizedId = normalizeModulePath(id)
  if (
    sets.workerCoreIds.has(id) ||
    normalizedId.endsWith('/src/main/diagnostics/main-blocking-call-slot.ts') ||
    normalizedId.endsWith('/src/main/diagnostics/main-sync-calls.ts') ||
    normalizedId.endsWith('/src/shared/remote-runtime/wsl-hosts/wsl-host-internal-gate.ts')
  ) {
    return `${UNPACKED_CHUNK_PREFIX}worker-core`
  }
  if (
    normalizedId.includes('/node_modules/zod/') ||
    normalizedId.endsWith('/src/shared/schema/lazy-zod-schema.ts')
  ) {
    return `${UNPACKED_CHUNK_PREFIX}zod`
  }
  // The Warp theme worker and CLI both use YAML. Keep it out of shared worker startup.
  if (normalizedId.includes('/node_modules/yaml/')) {
    return `${UNPACKED_CHUNK_PREFIX}yaml`
  }
  if (
    sets.watchdogWorkerIds.has(id) &&
    (sets.daemonIds.has(id) ||
      sets.cliIds.has(id) ||
      sets.unpackedWorkerIds.has(id) ||
      sets.sessionScannerIds.has(id) ||
      sets.zodFreeWorkerIds.has(id) ||
      sets.zodLightWorkerIds.has(id) ||
      sets.zodIsolatedWorkerIds.has(id))
  ) {
    return `${UNPACKED_CHUNK_PREFIX}worker-watchdog`
  }
  // The journal reader also imports parse5. Keep it off unrelated workers' startup paths.
  if (sets.pageMetadataParserIds.has(id)) {
    return `${UNPACKED_CHUNK_PREFIX}worker-page-parser`
  }
  if (
    sets.lightweightWorkerIds.has(id) &&
    (sets.daemonIds.has(id) ||
      sets.cliIds.has(id) ||
      sets.unpackedWorkerIds.has(id) ||
      sets.sessionScannerIds.has(id) ||
      sets.zodFreeWorkerIds.has(id) ||
      sets.zodLightWorkerIds.has(id) ||
      sets.zodIsolatedWorkerIds.has(id))
  ) {
    // Keeps login-shell code out of the journal workers, which load worker-shared near their size limit.
    if (normalizedId.includes('/src/main/shell-environment/')) {
      return `${UNPACKED_CHUNK_PREFIX}worker-login-shell`
    }
    return journalRoleSplit(
      id,
      sets,
      `${UNPACKED_CHUNK_PREFIX}worker-shared-journal`,
      `${UNPACKED_CHUNK_PREFIX}worker-shared-journal-writer`,
      `${UNPACKED_CHUNK_PREFIX}worker-shared`
    )
  }
  const scannerOrZodFree = classifyScannerAndZodFreeModule(
    id,
    normalizedId,
    isMainStatic,
    isDesktopStatic,
    sets
  )
  if (scannerOrZodFree) {
    return scannerOrZodFree
  }
  if (sets.cliIds.has(id) && sets.zodLightWorkerIds.has(id)) {
    // Include dynamic journal descendants (e.g. Find's URI helper) so first Find stays off unrelated CLI/worker chunks.
    return sets.zodIsolatedWorkerIds.has(id)
      ? `${UNPACKED_CHUNK_PREFIX}cli-zod-light-journal`
      : `${UNPACKED_CHUNK_PREFIX}cli-zod-light`
  }
  // The backend already loads daemon-startup. Keep its instance lock out of journal readers.
  if (
    sets.cliIds.has(id) &&
    sets.backendStaticIds.has(id) &&
    !sets.daemonIds.has(id) &&
    !sets.zodIsolatedWorkerIds.has(id)
  ) {
    return `${UNPACKED_CHUNK_PREFIX}daemon-startup`
  }
  if (sets.zodLightWorkerIds.has(id)) {
    return journalRoleSplit(
      id,
      sets,
      `${UNPACKED_CHUNK_PREFIX}workers-zod-light-journal`,
      `${UNPACKED_CHUNK_PREFIX}workers-zod-light-journal-writer`,
      isMainStatic
        ? `${UNPACKED_CHUNK_PREFIX}workers-zod-light-startup`
        : `${UNPACKED_CHUNK_PREFIX}workers-zod-light`
    )
  }
  if (
    sets.terminalEmulationIds.has(id) &&
    !isMainStatic &&
    !isDesktopStatic &&
    !sets.cliIds.has(id) &&
    !sets.zodIsolatedWorkerIds.has(id) &&
    !sets.unpackedWorkerIds.has(id) &&
    !sets.packedWorkerIds.has(id)
  ) {
    return TERMINAL_EMULATION_CHUNK
  }
  if (sets.daemonIds.has(id) && sets.zodIsolatedWorkerIds.has(id)) {
    return `${UNPACKED_CHUNK_PREFIX}daemon-zod-isolated`
  }
  if (sets.daemonIds.has(id)) {
    if (isMainStatic) {
      return `${UNPACKED_CHUNK_PREFIX}daemon-startup`
    }
    // Only the two daemon entries may reach the bootstrap chunk. Shared helpers include the Firefox LZ4 decoder.
    return sets.nonDaemonIds.has(id)
      ? `${UNPACKED_CHUNK_PREFIX}daemon-desktop`
      : `${UNPACKED_CHUNK_PREFIX}daemon`
  }
  if (sets.pluginHostStaticIds.has(id) && sets.zodIsolatedWorkerIds.has(id)) {
    return `${UNPACKED_CHUNK_PREFIX}plugin-host-zod`
  }
  if (sets.pluginHostStaticIds.has(id)) {
    return isMainStatic
      ? `${UNPACKED_CHUNK_PREFIX}plugin-host-startup`
      : `${UNPACKED_CHUNK_PREFIX}plugin-host`
  }
  if (sets.cliIds.has(id) && sets.zodIsolatedWorkerIds.has(id)) {
    return journalRoleSplit(
      id,
      sets,
      `${UNPACKED_CHUNK_PREFIX}cli-zod-shared`,
      `${UNPACKED_CHUNK_PREFIX}cli-zod-shared-writer`,
      `${UNPACKED_CHUNK_PREFIX}cli-zod-shared-lazy`
    )
  }
  if (sets.zodIsolatedWorkerIds.has(id)) {
    return classifyZodIsolatedModule(id, normalizedId, isMainStatic, isDesktopStatic, sets)
  }
  if (sets.cliIds.has(id) && isMainStatic && sets.profileIndexIds.has(id)) {
    return `${UNPACKED_CHUNK_PREFIX}cli-profile-startup`
  }
  if (sets.cliIds.has(id)) {
    if (isMainStatic) {
      return `${UNPACKED_CHUNK_PREFIX}cli-startup`
    }
    if (sets.packedWorkerIds.has(id) || sets.unpackedWorkerIds.has(id)) {
      return `${UNPACKED_CHUNK_PREFIX}cli-workers`
    }
    if (isDesktopStatic) {
      return `${UNPACKED_CHUNK_PREFIX}cli-desktop`
    }
    return `${UNPACKED_CHUNK_PREFIX}cli`
  }
  if (sets.unpackedWorkerIds.has(id)) {
    if (isMainStatic) {
      return `${UNPACKED_CHUNK_PREFIX}workers-startup`
    }
    return isDesktopStatic
      ? `${UNPACKED_CHUNK_PREFIX}workers-desktop`
      : `${UNPACKED_CHUNK_PREFIX}workers`
  }
  if (sets.lightweightWorkerIds.has(id)) {
    // Keep the extension JSON parser out of unrelated workers' startup paths.
    if (normalizedId.includes('/src/main/browser/extensions/')) {
      return 'packed-worker-extensions'
    }
    return 'packed-worker-light'
  }
  if (sets.watchdogWorkerIds.has(id)) {
    return 'packed-worker-watchdog'
  }
  if (sets.sttWorkerIds.has(id)) {
    return 'packed-worker-stt'
  }
  if (sets.zodFreeWorkerIds.has(id)) {
    return 'packed-worker-zodfree'
  }
  if (sets.packedWorkerIds.has(id)) {
    if (normalizedId.includes('/node_modules/pdfjs-dist/')) {
      return 'packed-workers-pdf'
    }
    if (isMainStatic) {
      return 'packed-workers-startup'
    }
    return isDesktopStatic ? 'packed-workers-desktop' : 'packed-workers'
  }
  if (sets.backendIds.has(id)) {
    if (sets.backendStaticIds.has(id)) {
      return 'packed-backend-bootstrap'
    }
    if (sets.backendUsageIds.has(id)) {
      return 'packed-backend-usage'
    }
    if (isMainStatic) {
      return 'packed-backend-startup'
    }
    if (sets.mainBackendReadyStaticIds.has(id)) {
      return 'packed-backend-ready'
    }
    if (sets.mainBootStaticIds.has(id)) {
      return 'packed-backend'
    }
    if (sets.mainDeferredStartupStaticIds.has(id)) {
      return 'packed-backend-deferred'
    }
    if (sets.mainPluginStartupStaticIds.has(id) || sets.mainPluginCatalogStaticIds.has(id)) {
      return 'packed-backend-plugin-startup'
    }
    // Shared by both isolated chunks: in either one, loading the other would load it too.
    if (sets.agentSessionStartupRpcIds.has(id) && sets.orchestrationDbIds.has(id)) {
      return 'packed-backend-deferred'
    }
    if (sets.agentSessionStartupRpcIds.has(id)) {
      return PACKED_BACKEND_AGENT_SESSION_CHUNK
    }
    if (sets.orchestrationDbIds.has(id)) {
      return PACKED_BACKEND_ORCHESTRATION_DB_CHUNK
    }
    if (sets.workspaceCleanupRunnerIds.has(id)) {
      return PACKED_BACKEND_WORKSPACE_CLEANUP_CHUNK
    }
    return sharedCount === 1 ? 'packed-backend-runtime' : classifyPackedBackendLazyChunk(id)
  }
  if (isMainStatic) {
    return 'main-startup'
  }
  if (sets.mainPreReadyLeafStaticIds.has(id)) {
    return `${PACKED_LAZY_CHUNK_PREFIX}pre-ready`
  }
  if (sets.mainBackendReadyStaticIds.has(id)) {
    return `${PACKED_LAZY_CHUNK_PREFIX}backend-ready`
  }
  if (sets.mainBootStaticIds.has(id)) {
    return `${PACKED_LAZY_CHUNK_PREFIX}boot`
  }
  if (sets.mainDeferredStartupStaticIds.has(id)) {
    return `${PACKED_LAZY_CHUNK_PREFIX}deferred`
  }
  if (sets.mainPluginStartupStaticIds.has(id)) {
    return `${PACKED_LAZY_CHUNK_PREFIX}plugin-startup`
  }
  if (sets.mainPluginCatalogStaticIds.has(id)) {
    return `${PACKED_LAZY_CHUNK_PREFIX}plugin-catalog`
  }
  return classifyMainLazyChunk(id)
}
