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
  codexTrustWorkerIds: Set<string>
  zodLightWorkerIds: Set<string>
  zodLightStaticIds: Set<string>
  zodIsolatedWorkerIds: Set<string>
  zodIsolatedStaticIds: Set<string>
  journalContinuationTranscriptIds: Set<string>
  daemonIds: Set<string>
  nonDaemonIds: Set<string>
  cliIds: Set<string>
  profileIndexIds: Set<string>
  unpackedWorkerIds: Set<string>
  packedWorkerIds: Set<string>
  nonUsagePackedWorkerIds: Set<string>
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

// Tiny pure transcript decoders shared with lazy-agents; in session-scanner they pull all ~215 KB into Main.
function isSessionScannerDesktopLeaf(normalizedId: string): boolean {
  return (
    normalizedId.endsWith('/src/main/ai-vault/scanners/droid/droid-message-visibility.ts') ||
    normalizedId.endsWith('/src/main/ai-vault/scanners/grok/session-scanner-grok-user-text.ts') ||
    normalizedId.endsWith('/src/main/ai-vault/scanners/muse/muse-ordering-ms.ts') ||
    normalizedId.endsWith('/src/shared/text-generation/text-task-prompt-openings.ts')
  )
}

function classifyZodIsolatedWorkerModule(
  id: string,
  normalizedId: string,
  isMainStatic: boolean,
  isDesktopStatic: boolean,
  sets: MainChunkGraphSets
): string {
  if (isMainStatic) {
    return `${UNPACKED_CHUNK_PREFIX}workers-zod-startup`
  }
  if (isDesktopStatic || isZodIsolatedEagerLeaf(normalizedId)) {
    return `${UNPACKED_CHUNK_PREFIX}workers-zod-desktop`
  }
  // Keep Ctrl+F markdown/parse5 projection and fork prep in workers-zod-lazy, while keeping
  // continuation-transcript helpers in workers-zod so lazy-agents never pulls remark/rehype/parse5.
  return sets.zodIsolatedStaticIds.has(id) || sets.journalContinuationTranscriptIds.has(id)
    ? `${UNPACKED_CHUNK_PREFIX}workers-zod`
    : `${UNPACKED_CHUNK_PREFIX}workers-zod-lazy`
}

function classifyPackedWorkerModule(
  id: string,
  normalizedId: string,
  isMainStatic: boolean,
  isDesktopStatic: boolean,
  sets: MainChunkGraphSets
): string {
  if (normalizedId.includes('/node_modules/pdfjs-dist/')) {
    return 'packed-workers-pdf'
  }
  if (isMainStatic) {
    return 'packed-workers-startup'
  }
  if (isDesktopStatic) {
    return 'packed-workers-desktop'
  }
  // Keep usage-scan-worker's shared helpers in packed-backend-usage so usage never loads unrelated workers.
  return sets.backendUsageIds.has(id) && !sets.nonUsagePackedWorkerIds.has(id)
    ? 'packed-backend-usage'
    : 'packed-workers'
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
    // The page metadata worker needs only this leaf; in worker-watchdog it loads the redaction code too.
    normalizedId.endsWith('/src/shared/text/surrogate-safe-text-slice.ts') ||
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
  // Warp theme parser shares these tiny leaves with backend startup; keep daemon/WSL chunks out of the worker.
  if (
    normalizedId.endsWith('/src/shared/terminal-themes/terminal-custom-themes.ts') ||
    normalizedId.endsWith('/src/shared/color/color-validation.ts')
  ) {
    return `${UNPACKED_CHUNK_PREFIX}worker-watchdog`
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
  // Keep the launcher's Windows job dependencies off unrelated workers' startup paths.
  if (
    normalizedId.endsWith('/windows-job-suspended-child.ts') ||
    normalizedId.endsWith('/windows-kill-on-close-job.ts') ||
    normalizedId.endsWith('/provider-child.ts') ||
    normalizedId.endsWith('/runtime-listener-delivery.ts')
  ) {
    return `${UNPACKED_CHUNK_PREFIX}worker-job`
  }
  // electron-updater (main-lazy-deferred) and page-metadata both use sax; keep parse5 (~165 KB) off boot.
  if (normalizedId.includes('/node_modules/sax/')) {
    return 'packed-worker-sax'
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
    // Keeps login-shell and Windows PATH code out of workers that load worker-shared near their size limit.
    return normalizedId.includes('/src/main/shell-environment/') ||
      /\/src\/main\/pty\/environment\/windows-(environment-path|path-registry-(fallback|reader))\.ts$/.test(
        normalizedId
      )
      ? `${UNPACKED_CHUNK_PREFIX}worker-login-shell`
      : `${UNPACKED_CHUNK_PREFIX}worker-shared`
  }
  if (
    sets.sessionScannerIds.has(id) &&
    (sets.daemonIds.has(id) || isDaemonScannerLeaf(normalizedId))
  ) {
    return `${UNPACKED_CHUNK_PREFIX}daemon-scanner-shared`
  }
  if (sets.sessionScannerIds.has(id) && (sets.zodFreeWorkerIds.has(id) || sets.cliIds.has(id))) {
    return `${UNPACKED_CHUNK_PREFIX}scanner-zodfree-shared`
  }
  if (sets.sessionScannerIds.has(id)) {
    if (isMainStatic || sets.zodLightStaticIds.has(id) || sets.zodIsolatedStaticIds.has(id)) {
      return `${UNPACKED_CHUNK_PREFIX}scanner-startup`
    }
    // One module the SQLite reader worker shares would otherwise load all of session-scanner there.
    return isDesktopStatic ||
      sets.zodLightWorkerIds.has(id) ||
      isSessionScannerDesktopLeaf(normalizedId)
      ? `${UNPACKED_CHUNK_PREFIX}session-scanner-desktop`
      : `${UNPACKED_CHUNK_PREFIX}session-scanner`
  }
  // The daemon's shared helpers (and backend bootstrap's Zod-free lock deps) stay Zod-free.
  if (
    (sets.daemonIds.has(id) && (sets.zodFreeWorkerIds.has(id) || sets.zodLightWorkerIds.has(id))) ||
    (sets.backendStaticIds.has(id) && sets.zodFreeWorkerIds.has(id))
  ) {
    return `${UNPACKED_CHUNK_PREFIX}daemon-zodfree-shared`
  }
  if (sets.zodFreeWorkerIds.has(id) && (sets.cliIds.has(id) || sets.unpackedWorkerIds.has(id))) {
    // The Zod workers (journal, bots, SQLite reader) need few of these and would load the whole chunk for them.
    if (sets.zodIsolatedWorkerIds.has(id) || sets.zodLightWorkerIds.has(id)) {
      return `${UNPACKED_CHUNK_PREFIX}worker-zodfree-shared`
    }
    // Main and the Codex trust worker load worker-zodfree, so code neither needs (mostly orchestration reads) stays out.
    return isMainStatic || sets.codexTrustWorkerIds.has(id)
      ? `${UNPACKED_CHUNK_PREFIX}worker-zodfree`
      : `${UNPACKED_CHUNK_PREFIX}worker-zodfree-lazy`
  }
  if (sets.cliIds.has(id) && sets.zodLightWorkerIds.has(id)) {
    return `${UNPACKED_CHUNK_PREFIX}cli-zod-light`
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
    return isMainStatic || sets.zodIsolatedStaticIds.has(id)
      ? `${UNPACKED_CHUNK_PREFIX}workers-zod-light-startup`
      : `${UNPACKED_CHUNK_PREFIX}workers-zod-light`
  }
  // Pure history-depth/seam helpers shared by packed-backend and node-daemon-emulation:
  // place above TERMINAL_EMULATION_CHUNK (55.5) so packed-backend never pulls @xterm/headless at boot.
  if (
    normalizedId.endsWith('/src/main/daemon/history/restoration/terminal-history-depth.ts') ||
    normalizedId.endsWith('/src/main/daemon/history/restoration/normal-buffer-seam.ts')
  ) {
    return `${UNPACKED_CHUNK_PREFIX}daemon-desktop`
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
    return `${UNPACKED_CHUNK_PREFIX}cli-zod-shared`
  }
  if (sets.zodIsolatedWorkerIds.has(id)) {
    return classifyZodIsolatedWorkerModule(id, normalizedId, isMainStatic, isDesktopStatic, sets)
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
    return classifyPackedWorkerModule(id, normalizedId, isMainStatic, isDesktopStatic, sets)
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
    if (sets.mainPluginStartupStaticIds.has(id)) {
      return 'packed-backend-plugin-startup'
    }
    if (sets.mainPluginCatalogStaticIds.has(id)) {
      return 'packed-backend-lazy-plugin-catalog'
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
