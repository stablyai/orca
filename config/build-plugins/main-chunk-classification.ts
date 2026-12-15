import {
  classifyMainLazyChunk,
  classifyPackedBackendLazyChunk,
  normalizeModulePath,
  PACKED_LAZY_CHUNK_PREFIX,
  UNPACKED_CHUNK_PREFIX
} from './main-chunk-entry-groups'

// Tiny pre-whenReady leaf helpers stay isolated from the controller/menu backend-ready chunk.
export const PRE_READY_LEAF_ROOT_SUFFIXES = [
  '/src/main/wsl/host-lifecycle/wsl-host-early-wake.ts',
  '/src/main/startup/diagnostics/event-loop-stall-probe.ts'
] as const

export const BACKEND_READY_BOOT_ROOT_SUFFIXES = [
  '/src/main/startup/main-process-ready-backend.ts',
  '/src/main/startup/main-window/main-window-controller.ts',
  '/src/main/startup/main-window/main-process-i18n-menu.ts',
  '/src/main/core-desktop/desktop-core-startup-failure.ts',
  '/src/main/system/system-boot.ts',
  '/src/main/wsl/discovery/wsl-installation.ts',
  '/src/main/startup/shell-environment/hydrate-shell-path.ts',
  '/src/main/startup/linux-runtime/linux-realtime-scheduling-guard.ts',
  '/src/main/updater/lifecycle/serve-supervisor-install-park.ts'
] as const

export const DESKTOP_BOOT_ROOT_SUFFIXES = [
  '/src/main/startup/main-process-ready-foundation.ts',
  '/src/main/startup/main-process-ready-runtime.ts',
  '/src/main/startup/runtime-startup/main-process-runtime-launch.ts',
  '/src/main/startup/main-window/main-process-i18n-menu.ts',
  '/src/main/startup/main-window/main-window-controller.ts',
  '/src/main/startup/main-window/main-window-core-services.ts',
  '/src/main/core-desktop/desktop-core-shutdown.ts',
  '/src/main/ipc/browser/desktop-browser-bridge-reconcile.ts',
  '/src/main/runtime/rpc/methods/plugins/plugin-list-rpc.ts'
] as const

// Post-first-paint startup maintenance, recovery, and push helpers stay isolated from heavy lazy domains.
export const DESKTOP_DEFERRED_STARTUP_ROOT_SUFFIXES = [
  '/src/main/startup/profile-startup/dev-education-suppression.ts',
  '/src/main/startup/quit/installed-bundle-replaced-prompt.ts',
  '/src/main/startup/pty-startup/legacy-worker-renderer-recovery.ts',
  '/src/main/runtime/terminal/adoption/unshown-live-terminal-placement.ts',
  '/src/main/startup/shell-environment/windows-shell-path-hydration.ts',
  '/src/main/startup/shell-environment/windows-desktop-shell-path-startup.ts',
  '/src/main/startup/windows-install-permissions/windows-install-dir-acl-recovery.ts',
  '/src/main/startup/serve-launch/serve-options.ts',
  '/src/main/updater/windows-bridge-onehop/config.ts',
  '/src/main/startup/wsl-startup/wsl-cli-reconciliation-startup-barrier.ts',
  '/src/main/host/serve-keychain-guard.ts',
  '/src/main/window/clipboard/clipboard-remote-file-copy.ts',
  '/src/main/computer/macos-permissions/macos-permission-status-leftover-reap.ts',
  '/src/main/cli/appimage/appimage-copy-pre-extraction.ts',
  '/src/main/runtime/push/desktop-push-service.ts',
  '/src/main/notifications/execution-host-push-coverage.ts',
  '/src/main/star-nag/service.ts',
  '/src/main/plugins/installation/plugin-git-temp-sweep.ts',
  '/src/main/workspaces/cleanup/workspace-cleanup-runner-startup.ts',
  '/src/main/workspaces/removal/worktree-trash.ts',
  '/src/main/claude/theme-sync/claude-code-theme-sync-schedule.ts',
  '/src/main/opencode/status-hooks/opencode-status-plugin-startup-refresh.ts',
  '/src/main/orcad/artifact-slots/orcad-artifact-cache-retention.ts',
  '/src/main/codex/history/index/codex-state-db-backfill-recovery.ts',
  '/src/main/codex/configuration/homes/codex-home-paths.ts',
  '/src/main/mcp-servers/agent-files/mcp-agent-file-sync.ts',
  '/src/main/theme/external-palette-watcher.ts'
] as const

// Core plugin startup + base IPC stay isolated from marketplace/skills/capture/misc lazy domains.
export const PLUGIN_STARTUP_ROOT_SUFFIXES = [
  '/src/main/startup/plugin-startup/main-process-plugins.ts',
  '/src/main/ipc/plugins/plugins.ts'
] as const

// Catalog/marketplace/management modules that must stay out of both startup/boot and plugin-startup closures.
export const FORBIDDEN_PLUGIN_CATALOG_MODULE_SUFFIXES = [
  '/src/main/plugins/catalog/plugin-marketplace-service.ts',
  '/src/main/plugins/catalog/plugin-marketplace-installer.ts',
  '/src/main/plugins/catalog/plugin-auto-updater.ts',
  '/src/main/plugins/catalog/required-team-plugin-installation.ts',
  '/src/main/plugins/bootstrap/plugin-bundled-bootstrap-coordinator.ts',
  '/src/main/ipc/plugins/plugin-marketplaces.ts',
  '/src/main/ipc/plugins/plugin-management-ipc.ts',
  '/src/main/ipc/plugins/plugin-frame-entry-ipc.ts'
] as const

// Deferred plugin runtime and catalog modules that must never enter synchronous entry, boot, or misc closures.
export const FORBIDDEN_DEFERRED_PLUGIN_MODULE_SUFFIXES = [
  ...PLUGIN_STARTUP_ROOT_SUFFIXES,
  '/src/main/plugins/plugin-service.ts',
  '/src/main/plugins/runtime/plugin-runtime-binding.ts',
  '/src/main/plugins/runtime/plugin-runtime-rpc.ts',
  '/src/main/plugins/catalog/plugin-kill-list-service.ts',
  '/src/main/plugins/catalog/plugin-install-stats-service.ts',
  '/src/main/startup/plugin-startup/main-process-plugin-rpc.ts',
  '/src/main/startup/plugin-startup/register-plugin-image-protocol.ts',
  '/src/main/startup/plugin-startup/team-plugin-policy-reconciliation.ts',
  '/src/main/runtime/rpc/methods/plugins/plugins.ts',
  '/src/main/runtime/rpc/methods/plugins/plugin-install-methods.ts',
  ...FORBIDDEN_PLUGIN_CATALOG_MODULE_SUFFIXES
] as const

const BACKEND_READY_BOOT_ROOT_SET = new Set<string>(BACKEND_READY_BOOT_ROOT_SUFFIXES)

// Desktop-core boot modules that must stay out of backend-owned ready boot.
export const FORBIDDEN_BACKEND_READY_DESKTOP_CORE_MODULE_SUFFIXES = [
  ...DESKTOP_BOOT_ROOT_SUFFIXES.filter((suffix) => !BACKEND_READY_BOOT_ROOT_SET.has(suffix)),
  '/src/main/core-desktop/desktop-core-composition.ts',
  '/src/main/runtime/orca-runtime.ts',
  '/src/main/persistence/loading-store/store.ts'
] as const

// Controller, menu, backend-ready, desktop-core, and desktop-boot modules that pre-ready leaf helpers must never reach.
export const FORBIDDEN_PRE_READY_MODULE_SUFFIXES = [
  '/src/main/startup/main-process-ready-backend.ts',
  '/src/main/startup/main-window/main-window-controller.ts',
  '/src/main/startup/main-window/main-process-i18n-menu.ts',
  '/src/main/core-desktop/desktop-core-composition.ts',
  ...DESKTOP_BOOT_ROOT_SUFFIXES,
  ...FORBIDDEN_BACKEND_READY_DESKTOP_CORE_MODULE_SUFFIXES
] as const

export type MainChunkGraphSets = {
  rawMainStaticIds: Set<string>
  mainPreReadyLeafStaticIds: Set<string>
  mainBackendReadyStaticIds: Set<string>
  mainBootStaticIds: Set<string>
  mainDeferredStartupStaticIds: Set<string>
  mainPluginStartupStaticIds: Set<string>
  workerCoreIds: Set<string>
  lightweightWorkerIds: Set<string>
  watchdogWorkerIds: Set<string>
  sttWorkerIds: Set<string>
  sessionScannerIds: Set<string>
  zodFreeWorkerIds: Set<string>
  zodLightWorkerIds: Set<string>
  zodIsolatedWorkerIds: Set<string>
  zodIsolatedStaticIds: Set<string>
  daemonIds: Set<string>
  cliIds: Set<string>
  profileIndexIds: Set<string>
  unpackedWorkerIds: Set<string>
  packedWorkerIds: Set<string>
  backendIds: Set<string>
  backendStaticIds: Set<string>
  backendUsageIds: Set<string>
}

export function classifyMainBuildModule(
  id: string,
  sharedCount: number,
  sets: MainChunkGraphSets
): string {
  const isMainStatic = sets.rawMainStaticIds.has(id)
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
  if (sets.lightweightWorkerIds.has(id) && sets.daemonIds.has(id)) {
    return `${UNPACKED_CHUNK_PREFIX}worker-daemon`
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
  if (
    sets.lightweightWorkerIds.has(id) &&
    (sets.cliIds.has(id) ||
      sets.unpackedWorkerIds.has(id) ||
      sets.sessionScannerIds.has(id) ||
      sets.zodFreeWorkerIds.has(id) ||
      sets.zodLightWorkerIds.has(id) ||
      sets.zodIsolatedWorkerIds.has(id))
  ) {
    return `${UNPACKED_CHUNK_PREFIX}worker-shared`
  }
  if (sets.sessionScannerIds.has(id) && sets.daemonIds.has(id)) {
    return `${UNPACKED_CHUNK_PREFIX}daemon-scanner-shared`
  }
  if (sets.sessionScannerIds.has(id) && sets.zodFreeWorkerIds.has(id)) {
    return `${UNPACKED_CHUNK_PREFIX}scanner-zodfree-shared`
  }
  if (sets.sessionScannerIds.has(id)) {
    return isMainStatic || sets.zodIsolatedStaticIds.has(id)
      ? `${UNPACKED_CHUNK_PREFIX}scanner-startup`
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
    return `${UNPACKED_CHUNK_PREFIX}worker-zodfree`
  }
  if (
    sets.cliIds.has(id) &&
    (sets.zodLightWorkerIds.has(id) ||
      (sets.backendStaticIds.has(id) &&
        !sets.daemonIds.has(id) &&
        !sets.zodIsolatedWorkerIds.has(id)))
  ) {
    return `${UNPACKED_CHUNK_PREFIX}cli-zod-light`
  }
  if (sets.zodLightWorkerIds.has(id)) {
    return isMainStatic || sets.zodIsolatedStaticIds.has(id)
      ? `${UNPACKED_CHUNK_PREFIX}workers-zod-light-startup`
      : `${UNPACKED_CHUNK_PREFIX}workers-zod-light`
  }
  if (sets.daemonIds.has(id) && sets.zodIsolatedWorkerIds.has(id)) {
    return `${UNPACKED_CHUNK_PREFIX}daemon-zod-isolated`
  }
  if (sets.daemonIds.has(id)) {
    return isMainStatic
      ? `${UNPACKED_CHUNK_PREFIX}daemon-startup`
      : `${UNPACKED_CHUNK_PREFIX}daemon`
  }
  if (sets.cliIds.has(id) && sets.zodIsolatedWorkerIds.has(id)) {
    return `${UNPACKED_CHUNK_PREFIX}cli-zod-shared`
  }
  if (sets.zodIsolatedWorkerIds.has(id)) {
    return isMainStatic
      ? `${UNPACKED_CHUNK_PREFIX}workers-zod-startup`
      : sets.zodIsolatedStaticIds.has(id)
        ? `${UNPACKED_CHUNK_PREFIX}workers-zod`
        : `${UNPACKED_CHUNK_PREFIX}workers-zod-lazy`
  }
  if (sets.cliIds.has(id) && isMainStatic && sets.profileIndexIds.has(id)) {
    return `${UNPACKED_CHUNK_PREFIX}cli-profile-startup`
  }
  if (sets.cliIds.has(id)) {
    return isMainStatic
      ? `${UNPACKED_CHUNK_PREFIX}cli-startup`
      : sets.packedWorkerIds.has(id) || sets.unpackedWorkerIds.has(id)
        ? `${UNPACKED_CHUNK_PREFIX}cli-workers`
        : `${UNPACKED_CHUNK_PREFIX}cli`
  }
  if (sets.unpackedWorkerIds.has(id)) {
    return isMainStatic
      ? `${UNPACKED_CHUNK_PREFIX}workers-startup`
      : `${UNPACKED_CHUNK_PREFIX}workers`
  }
  if (sets.lightweightWorkerIds.has(id)) {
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
    return isMainStatic ? 'packed-workers-startup' : 'packed-workers'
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
  return classifyMainLazyChunk(id)
}
