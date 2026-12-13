import { ipcMain, nativeTheme, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'

// oxlint-disable-next-line no-restricted-imports -- application handlers installed here move with the IPC registry, not the native window
import type { Store } from '../persistence/loading-store/store'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import {
  acknowledgePendingTccPromptNotice,
  consumePendingTccPromptNotice,
  dismissTccPromptNotice,
  releasePendingTccPromptNotice
} from '../macos-permissions/macos-tcc-prompt-notice'
import { registerRepoHandlers } from '../ipc/repos'
import { setRepoRemoteClientNotifier } from '../ipc/repos/repos-changed-notification'
import { setWorktreeCatalogRemoteClientNotifier } from '../ipc/worktrees/listing/watched-worktree-catalog-notification'
import { registerWorktreeHandlers } from '../ipc/worktrees'
import { registerWorkspaceCleanupHandlers } from '../ipc/workspace-cleanup/workspace-cleanup'
import { registerPtyHandlers } from '../ipc/pty/register-handlers'
import type {
  CodexHomePtySpawnedLifecycleArgs,
  GetSelectedCodexHomePath,
  PrepareCodexSessionResume
} from '../ipc/pty/host-env/types'
import { registerLazyDaemonManagementHandlers } from '../ipc/pty/ipc/lazy-pty-management-ipc'
import { registerSshHandlers } from '../ipc/ssh/ssh'
import { browserManager } from '../browser/guest-lifecycle/manager/browser-manager'
import {
  hasSystemMediaAccess,
  requestSystemMediaAccess
} from '../browser/site-settings/permissions/browser-media-access'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hasWorkingUpdateAgents } from '../updater/lifecycle/update-agent-activity'
import type { RuntimeWorktreeLifecycleEvent } from '../runtime/workspaces/lifecycle/worktree-lifecycle-event'
import type {
  PreQuitCleanupFailureMode,
  UpdateInstallMode
} from '../updater/lifecycle/updater-state'
import { listLiveDaemonPtyIds } from '../daemon/providers/lifecycle/daemon-provider-state'
import type { ClaudeRuntimeAuthPreparation } from '../claude-accounts/runtime-auth/runtime-auth-types'
import type { ClaudeAccountSelectionTarget } from '../claude-accounts/selection/runtime-selection'
import {
  scheduleWorktreeBaseDirectoryWatcherSync,
  setWorktreeBaseDirectoryWatcherSyncContext
} from '../ipc/worktrees/creation/worktree-base-directory-watcher'
import { startLazyFolderRepoGitUpgradeWatch } from '../ipc/worktrees/listing/lazy-folder-repo-git-upgrade'
import { scheduleMainWindowAutoUpdaterSetup } from '../updater/lifecycle/main-window-updater'
import { registerRuntimeWindowLifecycle } from './runtime-window-lifecycle'
import { registerDroppedPathPreparation } from './file-drop/dropped-path-preparation-ipc'
import { isPluginFramePermissionRequest } from './security/host-frame-permission-policy'
import { installPluginDesktopFrameServices } from '../plugins/panels/desktop-actions/plugin-frame-desktop-services'

let appReloadHandlerTokenCounter = 0
let activeAppReloadHandlerToken: number | null = null
let tccPromptHandlerTokenCounter = 0
let activeTccPromptHandlerToken: number | null = null

const OPENCODE_CONFIG_DIR_GC_DELAY_MS = 3 * 60_000
let openCodeConfigDirGcScheduled = false

export async function attachMainWindowServices(
  mainWindow: BrowserWindow,
  store: Store,
  nativeSettings: NativeSettingsProjection,
  runtime: OrcaRuntimeService,
  getSelectedCodexHomePath?: GetSelectedCodexHomePath,
  prepareClaudeAuth?: (
    target?: ClaudeAccountSelectionTarget
  ) => Promise<ClaudeRuntimeAuthPreparation>,
  options?: {
    deferSshInitialization?: boolean
    hostInitialization?: Promise<void>
    prepareCodexSessionResume?: PrepareCodexSessionResume
    awaitLocalPtyStartup?: () => Promise<void>
    awaitLocalPtyProviderStartup?: () => Promise<void>
    onBeforeRendererReload?: (args: { webContentsId: number; ignoreCache: boolean }) => void
    // Skip the crash-recovery reload in PTY orphan sweeping (#5787).
    isRecoveryReloadInFlight?: (webContentsId: number) => boolean
    onCodexHomePtySpawned?: (args: CodexHomePtySpawnedLifecycleArgs) => void
    onPtyExit?: (id: string, exitSequence: number) => void
    onBeforeUpdateQuit?: () => void | Promise<void>
    onBeforeUpdateQuitFailure?: PreQuitCleanupFailureMode
    updateInstallMode?: UpdateInstallMode
    isServeMode?: boolean
    onWorktreeLifecycle?: (event: RuntimeWorktreeLifecycleEvent) => void
  }
): Promise<void> {
  registerAppReloadHandler(mainWindow, options?.onBeforeRendererReload)
  registerRepoHandlers(mainWindow, store, runtime)
  // Repo IPC mutations must invalidate paired-client catalogs too (#11994).
  setRepoRemoteClientNotifier(runtime)
  setWorktreeCatalogRemoteClientNotifier(runtime)
  registerWorktreeHandlers(mainWindow, store, runtime, {
    onWorktreeLifecycle: options?.onWorktreeLifecycle
  })
  // Repo/settings mutations resync watchers through this window context.
  setWorktreeBaseDirectoryWatcherSyncContext(store, mainWindow, (paths) => {
    void import('../ipc/filesystem/watchers/filesystem-watcher-local-subscription').then(
      ({ rewatchLocalRootAfterRemount }) =>
        Promise.all([...paths].map(rewatchLocalRootAfterRemount))
    )
  })
  scheduleWorktreeBaseDirectoryWatcherSync(store, mainWindow)
  // Folder projects have no watcher target; poll for external git init so they upgrade without restart (#11477).
  startLazyFolderRepoGitUpgradeWatch(store, mainWindow)
  registerWorkspaceCleanupHandlers(store, () => runtime.getExistingOrchestrationDb(), runtime)
  registerPtyHandlers(
    mainWindow,
    runtime,
    getSelectedCodexHomePath,
    () => store.getSettings(),
    prepareClaudeAuth,
    store,
    {
      prepareCodexSessionResume: options?.prepareCodexSessionResume,
      awaitLocalPtyStartup: options?.awaitLocalPtyStartup,
      awaitLocalPtyProviderStartup: options?.awaitLocalPtyProviderStartup,
      isRecoveryReloadInFlight: options?.isRecoveryReloadInFlight,
      onCodexHomePtySpawned: options?.onCodexHomePtySpawned,
      onPtyExit: options?.onPtyExit,
      systemPrefersDark: () => nativeTheme.shouldUseDarkColors
    }
  )
  // Register after PTY handlers so macOS reactivation reinstalls management IPC (docs/daemon-staleness-ux.md §Phase 1).
  registerLazyDaemonManagementHandlers()
  // Background git worktree list can trigger protected-folder prompts on macOS; use remembered IDs.
  void import('../pty/history/terminal-history-gc').then(({ scheduleHistoryGc }) => {
    scheduleHistoryGc(async () => {
      // An unknown daemon inventory keeps every session folder but still runs the rest of the GC.
      const [{ getKnownWorktreeIdsForHistoryGc }, liveSessionIds] = await Promise.all([
        import('../pty/history/history-gc-worktree-ids'),
        listLiveDaemonPtyIds().catch(() => null)
      ])
      return {
        ...getKnownWorktreeIdsForHistoryGc(store),
        liveSessionIds: liveSessionIds && new Set(liveSessionIds)
      }
    })
  })
  if (!openCodeConfigDirGcScheduled) {
    openCodeConfigDirGcScheduled = true
    // Defer loading opencode hook service until the 3-minute overlay GC delay actually elapses.
    const openCodeGcTimer = setTimeout(() => {
      void import('../opencode/status-hooks/hook-service').then(
        ({ openCodeHookService, openCode2HookService }) => {
          openCodeHookService.configDirGc.schedule(listLiveDaemonPtyIds, 0)
          openCode2HookService.configDirGc.schedule(listLiveDaemonPtyIds, 0)
        }
      )
    }, OPENCODE_CONFIG_DIR_GC_DELAY_MS)
    openCodeGcTimer.unref()
  }
  const localPtyProviderStartupReady = options?.awaitLocalPtyProviderStartup?.()
  const hydrateLocalPty = (): Promise<void> =>
    import('../memory/hydrate-local-pty-registry').then(({ hydrateLocalPtyRegistryAtBoot }) =>
      hydrateLocalPtyRegistryAtBoot(store)
    )
  if (localPtyProviderStartupReady) {
    void localPtyProviderStartupReady.then(hydrateLocalPty).catch((error) => {
      console.warn(
        '[memory] Deferred pty-registry hydration skipped:',
        error instanceof Error ? error.message : String(error)
      )
    })
  } else {
    void hydrateLocalPty()
  }
  const sshReady = registerSshHandlers(
    store,
    () => mainWindow,
    runtime,
    options?.hostInitialization
  )
  if (options?.deferSshInitialization) {
    void sshReady.catch((error: unknown) =>
      console.warn('[startup] SSH initialization failed:', error)
    )
  } else {
    await sshReady
  }
  registerDroppedPathPreparation(mainWindow, async () => {
    const [{ ensureStructuredAgentSessionHostUnlessRefused }, { getAgentSessionAttachmentStore }] =
      await Promise.all([
        import('../runtime/agent-session/installation/structured-agent-session-host-refusal'),
        import('../native-chat/agent-session-attachments/agent-session-attachment-store-registry')
      ])
    await ensureStructuredAgentSessionHostUnlessRefused(() =>
      runtime.ensureStructuredAgentSessionHost()
    )
    return getAgentSessionAttachmentStore()
  })
  registerTccPromptNoticeHandlers(mainWindow)
  scheduleMainWindowAutoUpdaterSetup(mainWindow, nativeSettings, {
    ...options,
    hasWorkingAgents: () => hasWorkingUpdateAgents(runtime.getAgentStatusSnapshotFn?.() ?? [])
  })
  registerRuntimeWindowLifecycle(mainWindow, runtime)

  installPluginDesktopFrameServices(mainWindow, store)
  const allowedPermissions = new Set(['media', 'fullscreen', 'pointerLock'])
  mainWindow.webContents.session.setPermissionRequestHandler(
    (_webContents, permission, callback, details) => {
      // Plugin srcdoc frames share this session but never the app's trust.
      if (isPluginFramePermissionRequest(details)) {
        callback(false)
        return
      }
      if (permission === 'media') {
        void requestSystemMediaAccess(details).then(callback, (error: unknown) => {
          console.error('[permissions] Failed to request media access:', error)
          callback(false)
        })
        return
      }
      callback(allowedPermissions.has(permission))
    }
  )
  mainWindow.webContents.session.setPermissionCheckHandler(
    (webContents, permission, _origin, details) => {
      // Electron's typings omit 'local-fonts', which Chromium checks before queryLocalFonts().
      const permissionName: string = permission
      // Only the app frame's font picker may list fonts; not subframes or other default-session pages.
      if (permissionName === 'local-fonts') {
        return webContents?.id === mainWindow.webContents.id && details.isMainFrame === true
      }
      if (permission !== 'media') {
        return allowedPermissions.has(permission)
      }
      return hasSystemMediaAccess(details?.mediaType)
    }
  )

  // A reloaded window starts with no tab muted; main's copy of its mutes follows.
  mainWindow.webContents.on('did-navigate', () => browserManager.windowPageRows.clearTabMutes())
  mainWindow.on('closed', () => {
    // Drop guest registrations so stale tab/webContents IDs cannot survive close or hot reload.
    browserManager.unregisterAll()
  })
}

function registerTccPromptNoticeHandlers(mainWindow: BrowserWindow): void {
  const handlerToken = ++tccPromptHandlerTokenCounter
  if (activeTccPromptHandlerToken !== null) {
    releasePendingTccPromptNotice(activeTccPromptHandlerToken)
  }
  activeTccPromptHandlerToken = handlerToken
  const consumeChannel = 'macosTccPrompts:consumePending'
  const acknowledgeChannel = 'macosTccPrompts:acknowledgePending'
  const releaseChannel = 'macosTccPrompts:releasePending'
  const dismissChannel = 'macosTccPrompts:dismiss'
  ipcMain.removeHandler(consumeChannel)
  ipcMain.removeHandler(acknowledgeChannel)
  ipcMain.removeHandler(releaseChannel)
  ipcMain.removeHandler(dismissChannel)
  const mainWebContents = mainWindow.webContents
  const releaseOwnerClaim = (): void => releasePendingTccPromptNotice(handlerToken)
  // Reload/crash destroys renderer claim callbacks without closing the window.
  mainWebContents.on('did-start-loading', () => {
    if (mainWebContents.isLoadingMainFrame()) {
      releaseOwnerClaim()
    }
  })
  mainWebContents.on('render-process-gone', releaseOwnerClaim)
  const ownsNotice = (event: IpcMainInvokeEvent): boolean =>
    !mainWindow.isDestroyed() && !mainWebContents.isDestroyed() && event.sender === mainWebContents
  ipcMain.handle(consumeChannel, (event) =>
    ownsNotice(event) ? consumePendingTccPromptNotice(handlerToken) : null
  )
  ipcMain.handle(acknowledgeChannel, (event, claimId: number) => {
    if (ownsNotice(event) && Number.isSafeInteger(claimId)) {
      acknowledgePendingTccPromptNotice(handlerToken, claimId)
    }
  })
  ipcMain.handle(releaseChannel, (event, claimId: number) => {
    if (ownsNotice(event) && Number.isSafeInteger(claimId)) {
      releasePendingTccPromptNotice(handlerToken, claimId)
    }
  })
  ipcMain.handle(dismissChannel, (event) => {
    if (ownsNotice(event)) {
      dismissTccPromptNotice()
    }
  })
  // Windowless macOS must release closures; late old-window close must not clear replacement handlers.
  mainWindow.on('closed', () => {
    if (activeTccPromptHandlerToken !== handlerToken) {
      return
    }
    releaseOwnerClaim()
    ipcMain.removeHandler(consumeChannel)
    ipcMain.removeHandler(acknowledgeChannel)
    ipcMain.removeHandler(releaseChannel)
    ipcMain.removeHandler(dismissChannel)
    activeTccPromptHandlerToken = null
  })
}

function registerAppReloadHandler(
  mainWindow: BrowserWindow,
  onBeforeRendererReload?: (args: { webContentsId: number; ignoreCache: boolean }) => void
): void {
  // Process-global IPC outlives windows; guard both window and WebContents lifetimes.
  const handlerToken = ++appReloadHandlerTokenCounter
  activeAppReloadHandlerToken = handlerToken
  const mainWebContents = mainWindow.webContents
  ipcMain.removeHandler('app:reload')
  ipcMain.handle('app:reload', async (event) => {
    if (
      mainWindow.isDestroyed() ||
      mainWebContents.isDestroyed() ||
      event.sender !== mainWebContents
    ) {
      return
    }
    const { reloadWithRendererCheckpoint } =
      await import('./renderer-relays/native-unload-coordinator')
    return reloadWithRendererCheckpoint(mainWebContents, false, onBeforeRendererReload)
  })
  mainWindow.on('closed', () => {
    if (activeAppReloadHandlerToken !== handlerToken) {
      return
    }
    // Remove the process-global handler so windowless macOS does not retain a closed window.
    ipcMain.removeHandler('app:reload')
    activeAppReloadHandlerToken = null
  })
}
