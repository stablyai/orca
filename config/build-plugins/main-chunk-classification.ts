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
  browserHostIds: Set<string>
  browserCommandIds: Set<string>
  browserIds: Set<string>
  actionIds: Set<string>
  toolIds: Set<string>
  mainBackendAfterPaintStaticIds: Set<string>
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
  zodIsolatedWorkerIds: Set<string>
  zodIsolatedStaticIds: Set<string>
  daemonIds: Set<string>
  nonDaemonIds: Set<string>
  cliIds: Set<string>
  profileIndexIds: Set<string>
  unpackedWorkerIds: Set<string>
  packedWorkerIds: Set<string>
  backendIds: Set<string>
  backendCoreStartupIds: Set<string>
  backendFirstChatIds: Set<string>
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

function classifyBackendDesktopModule(
  id: string,
  sets: MainChunkGraphSets,
  packed: boolean
): string | undefined {
  const prefix = packed ? 'packed-backend-' : `${PACKED_LAZY_CHUNK_PREFIX}backend-`
  const afterPaint = sets.mainBackendAfterPaintStaticIds.has(id)
  const browserCommand = sets.browserCommandIds.has(id)
  const action = sets.actionIds.has(id)
  const tool = sets.toolIds.has(id)
  if (sets.mainBackendReadyStaticIds.has(id)) {
    return `${prefix}ready`
  }
  if (afterPaint) {
    return `${prefix}after-paint`
  }
  const browser = sets.browserIds.has(id)
  if (browser || sets.browserHostIds.has(id)) {
    // Other desktop handlers and startup maintenance must not load the browser hub.
    if (action || tool || isDesktopStartupStatic(id, sets)) {
      return `${prefix}browser-shared`
    }
    return browser ? `${prefix}browser` : `${prefix}browser-host`
  }
  // Normal startup shares these dependencies but must not pull in the handlers.
  if (packed && (action || tool || browserCommand) && sets.mainBootStaticIds.has(id)) {
    return action ? 'packed-backend-action-shared' : 'packed-backend-tool-shared'
  }
  if (action) {
    return `${prefix}actions`
  }
  if (tool) {
    return `${prefix}tools`
  }
  return browserCommand ? `${prefix}browser-commands` : undefined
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
  if (sets.sessionScannerIds.has(id) && sets.zodFreeWorkerIds.has(id)) {
    return `${UNPACKED_CHUNK_PREFIX}scanner-zodfree-shared`
  }
  if (sets.sessionScannerIds.has(id)) {
    if (isMainStatic || sets.zodIsolatedStaticIds.has(id)) {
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
  // Desktop history restoration needs these helpers without loading the terminal emulator.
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
    if (isMainStatic) {
      return `${UNPACKED_CHUNK_PREFIX}workers-zod-startup`
    }
    if (isDesktopStatic || isZodIsolatedEagerLeaf(normalizedId)) {
      return `${UNPACKED_CHUNK_PREFIX}workers-zod-desktop`
    }
    return sets.zodIsolatedStaticIds.has(id)
      ? `${UNPACKED_CHUNK_PREFIX}workers-zod`
      : `${UNPACKED_CHUNK_PREFIX}workers-zod-lazy`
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
    const desktop = classifyBackendDesktopModule(id, sets, true)
    if (desktop) {
      return desktop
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
    if (sharedCount === 1) {
      return 'packed-backend-runtime'
    }
    if (sets.backendCoreStartupIds.has(id)) {
      return 'packed-backend-core-startup'
    }
    const domain = classifyPackedBackendLazyChunk(id)
    if (
      sets.backendFirstChatIds.has(id) &&
      /^packed-backend-lazy-(misc|workspace|integrations)$/.test(domain)
    ) {
      return 'packed-backend-first-chat'
    }
    return domain
  }
  if (isMainStatic) {
    return 'main-startup'
  }
  if (sets.mainPreReadyLeafStaticIds.has(id)) {
    return `${PACKED_LAZY_CHUNK_PREFIX}pre-ready`
  }
  const desktop = classifyBackendDesktopModule(id, sets, false)
  if (desktop) {
    return desktop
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
