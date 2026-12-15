import {
  app,
  dialog,
  type BrowserWindow,
  type MessageBoxOptions,
  type MessageBoxReturnValue
} from 'electron'
import type { UpdateCheckOptions } from '../../../shared/updater/update-status-types'
import type { AppMenuQuitHandlers } from '../../menu/app-menu-quit-item'
import type { createWebContentsTimedFlag } from './web-contents-timed-flag'
import { recordCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/crash-breadcrumb-store'
import {
  isNativeUpdateInstallUnderWay,
  isQuittingForUpdate,
  loadUpdaterService
} from '../../updater/updater-service-slot'
import {
  createSystemTray,
  setMacMenuBarIconVisible,
  type SystemTrayOptions
} from '../../tray/system-tray'
import { loadCachedRolloutConfig } from '../../updater/rollout/rollout-flags'
import { ensureAutoUpdaterConfigured } from '../../updater/lifecycle/main-window-updater'
import {
  focusExistingMainWindow,
  safelyRevealWindow
} from '../../window/activation/focus-existing-window'
import { isWindowShownAndVisible } from '../../window/visibility/main-window-visibility'
import { mainProcessState as state } from '../main-process-state'
import { appWindows, mainWindow } from '../../window/app-window-registry'
import { quitCompletely } from '../quit/main-process-quit'
import { quitTeardownStartGate } from '../quit/quit-teardown-start-gate'
import { markUserQuitWindowClose } from '../../window/main-window/user-quit-window-close'
import { isBlockingInstallDirAclRepairInFlight } from '../windows-install-permissions/windows-install-dir-acl-recovery'
import {
  confirmQuitAndStopAllSessions,
  explainStopAllSessionsUnavailable
} from '../quit/quit-and-stop-all-sessions-prompt'
import { isHoldingForNewerProtocolDaemon } from '../../daemon/providers/routing/daemon-newer-protocol-hold'
import { getDaemonProvider } from '../../daemon/providers/lifecycle/daemon-provider-state'
import type { MainWindowOpenOptions } from '../../window/main-window/main-window-contracts'
import type { DesktopActivationRequest } from '../serve-launch/serve-desktop-activation'
import type { OpenInMainWindowRequest } from '../../../shared/window-ownership/main-window-view-request'
import { setAppWindowOpenSettingsHandler } from '../../window/app-window-chrome-ipc'
import { setSelectWorkspaceMainWindowOpener } from '../../window/ownership/workspace-selection'

// Inject the opener to avoid an actions/lifecycle import cycle.
let openWindow: (options?: MainWindowOpenOptions) => BrowserWindow | Promise<BrowserWindow>
export function setMainWindowOpener(
  opener: (options?: MainWindowOpenOptions) => BrowserWindow | Promise<BrowserWindow>
): void {
  openWindow = opener
  setAppWindowOpenSettingsHandler(openSettingsFromSystemMenu)
  setSelectWorkspaceMainWindowOpener({
    canOpen: () =>
      !isWindowRevealBlocked() &&
      !isQuittingForUpdate() &&
      !isBlockingInstallDirAclRepairInFlight(),
    open: () => openWindow()
  })
}

// Not isQuittingForUpdate: preflight and deferred staging can abort or stall with the app still in use.
const isWindowRevealBlocked = (): boolean =>
  isNativeUpdateInstallUnderWay() || quitTeardownStartGate.hasStarted()

export function focusExistingWindow(request: DesktopActivationRequest = {}): void {
  focusExistingMainWindow({
    app,
    background: request.background === true,
    getWindow: () => mainWindow(),
    openWindow,
    // Repair rewrites renderer DACLs; second-click activation during a blank launch must wait for the gated opener.
    // A window opened after committed quit teardown binds to dying services and hangs the exit (#37625).
    canOpenWindow: () =>
      !isBlockingInstallDirAclRepairInFlight() && !quitTeardownStartGate.hasStarted(),
    warn: console.warn
  })
}

export function showMainWindowFromTray(): void {
  if (isWindowRevealBlocked()) {
    return
  }
  const window = mainWindow()
  if (window) {
    safelyRevealWindow(window)
    return
  }
  if (!isQuittingForUpdate()) {
    void Promise.resolve(openWindow()).catch((error: unknown) =>
      console.warn('[window] Failed to open main window', error)
    )
  }
}

/** Shows the main window and sends it a one-shot intent, also queued for a renderer that mounts later. */
function sendOneShotToMainWindow(
  channel: string,
  pending: ReturnType<typeof createWebContentsTimedFlag>,
  durationMs: number
): boolean {
  if (isWindowRevealBlocked()) {
    return false
  }
  showMainWindowFromTray()
  const targetWindow = mainWindow()
  if (!targetWindow) {
    return false
  }
  pending.mark(targetWindow.webContents.id, durationMs)
  targetWindow.webContents.send(channel)
  return true
}

/** Shows or opens the main window and routes an app-wide view (Settings, Tasks, Automations, etc.) to it. */
export async function openAppViewInMainWindow(request: OpenInMainWindowRequest): Promise<boolean> {
  if (isWindowRevealBlocked()) {
    return false
  }
  let target = mainWindow()
  let created = false
  if (target) {
    safelyRevealWindow(target)
  } else if (!isQuittingForUpdate() && !isBlockingInstallDirAclRepairInFlight()) {
    try {
      target = await openWindow()
      created = true
    } catch (error: unknown) {
      console.warn('[window] Failed to open main window', error)
      return false
    }
  }
  if (!target || target.isDestroyed() || target.webContents.isDestroyed()) {
    return false
  }
  const webContentsId = target.webContents.id
  if (created || target.webContents.isLoadingMainFrame()) {
    state.pendingOpenMainView.set(webContentsId, request)
  } else {
    state.pendingOpenMainView.clear(webContentsId)
    target.webContents.send('ui:openMainView', request)
  }
  if (request.view === 'settings') {
    recordCrashBreadcrumb('settings_opened')
  }
  return true
}

export function consumePendingOpenMainView(webContentsId: number): OpenInMainWindowRequest | null {
  return state.pendingOpenMainView.consume(webContentsId)
}

export function openSettingsFromSystemMenu(): void {
  void openAppViewInMainWindow({ view: 'settings' })
}

/** On serve, user Quit closes desktop windows while paired clients keep the server (#15537); signals/supervisor/updates still quit the process. */
export function quitFromUserCommand(): void {
  if (state.isServeMode) {
    // Offscreen automation windows belong to the runtime and must survive desktop-window close.
    const main = mainWindow()
    for (const { window } of appWindows()) {
      if (window === main) {
        markUserQuitWindowClose(window)
      }
      window.close()
    }
    return
  }
  // Let before-quit mark isQuitting so prevented macOS deferred-install quits cannot latch suppression.
  app.quit()
}

function quitFromSystemTray(quit: () => void = quitFromUserCommand): void {
  if (mainWindow()) {
    showMainWindowFromTray()
  }
  quit()
}

// Why bounded: a renderer that never pulls the request must not stop sessions on a later reload.
const QUIT_AND_STOP_ALL_SESSIONS_REQUEST_TTL_MS = 30_000
let quitAndStopAllSessionsConfirming = false
// The renderer that consumed the request; only it may then ask main to quit.
let stoppingAllSessionsWebContentsId: number | null = null

export function showMessageBoxOnMainWindow(
  options: MessageBoxOptions
): Promise<MessageBoxReturnValue> {
  const window = mainWindow()
  return isWindowShownAndVisible(window)
    ? dialog.showMessageBox(window, options)
    : dialog.showMessageBox(options)
}

/**
 * Quit Completely (app menu, tray): after confirmation the renderer runs Settings'
 * Kill all sessions, then asks main to quit. The renderer does the work because Kill all also
 * retires the tabs, so nothing reopens or resumes them on next launch.
 */
export function quitAndStopAllSessionsFromUserCommand(): void {
  // Why: under orca serve a user Quit only closes the windows (#15537), so this would never quit.
  if (state.isServeMode || quitAndStopAllSessionsConfirming || isWindowRevealBlocked()) {
    return
  }
  quitAndStopAllSessionsConfirming = true
  // Why reveal first: the dialog is a sheet on this window, invisible while it is minimized or hidden.
  if (mainWindow()) {
    showMainWindowFromTray()
  }
  // Why before asking: without a daemon provider (starting or failed) or with a newer version's daemon held,
  // Kill all can't list every session, so it would close every tab and then refuse.
  const ask: typeof confirmQuitAndStopAllSessions =
    getDaemonProvider() && !isHoldingForNewerProtocolDaemon()
      ? confirmQuitAndStopAllSessions
      : explainStopAllSessionsUnavailable
  void ask(showMessageBoxOnMainWindow)
    .then((confirmed) => {
      if (
        confirmed &&
        !sendOneShotToMainWindow(
          'ui:quitAndStopAllSessions',
          state.pendingQuitAndStopAllSessions,
          QUIT_AND_STOP_ALL_SESSIONS_REQUEST_TTL_MS
        )
      ) {
        console.warn('[quit] Quit Completely confirmed, but no main window could take the request')
      }
    })
    .catch((error) => console.error('[quit] Quit Completely failed:', error))
    .finally(() => {
      quitAndStopAllSessionsConfirming = false
    })
}

/** One-shot: true only for the renderer the confirmed request was sent to, before it expires. */
export function consumeQuitAndStopAllSessionsRequest(senderWebContentsId: number): boolean {
  const requested = state.pendingQuitAndStopAllSessions.matches(senderWebContentsId, {
    consume: true
  })
  if (requested) {
    stoppingAllSessionsWebContentsId = senderWebContentsId
  }
  return requested
}

/** The renderer that consumed the request stopped every session; quit unless the daemon still lists one. */
export async function quitAfterRendererStoppedAllSessions(
  senderWebContentsId: number
): Promise<boolean> {
  if (stoppingAllSessionsWebContentsId !== senderWebContentsId) {
    return false
  }
  stoppingAllSessionsWebContentsId = null
  const { confirmNoDaemonSessionsRemain } = await import('../../ipc/pty/ipc/pty-management')
  if (!(await confirmNoDaemonSessionsRemain())) {
    console.warn('[quit] A terminal session is still listed after Kill all; staying open')
    return false
  }
  // Why reveal: the window may have been hidden while Kill all ran, and a quit-time save prompt must show.
  quitFromSystemTray(quitCompletely)
  return true
}

export function runUserInitiatedUpdateCheck(options?: UpdateCheckOptions): void {
  void ensureAutoUpdaterConfigured()
    .then(() => loadUpdaterService())
    .then((updaterService) => updaterService.checkForUpdatesFromMenu(options))
    .catch((error: unknown) => {
      console.warn('[updater] menu update check failed:', error)
    })
}

export function getSystemTrayOptions(): SystemTrayOptions | null {
  const store = state.store
  if (!store) {
    return null
  }
  return {
    appIcon: store.getSettings().appIcon,
    isDevInstance: state.devInstanceIdentity?.isDev ?? false,
    devInstanceLabel: state.devInstanceIdentity?.devLabel ?? null,
    installId: store.getSettings().telemetry?.installId ?? null,
    onOpen: showMainWindowFromTray,
    onOpenSettings: openSettingsFromSystemMenu,
    onCheckForUpdates: () => {
      if (isWindowRevealBlocked()) {
        return
      }
      showMainWindowFromTray()
      runUserInitiatedUpdateCheck()
    },
    onQuit: () => quitFromSystemTray(),
    ...(state.isServeMode
      ? {}
      : { onQuitAndStopAllSessions: quitAndStopAllSessionsFromUserCommand })
  }
}

export function getAppMenuQuitHandlers(): AppMenuQuitHandlers {
  return state.isServeMode
    ? { onQuit: quitFromUserCommand }
    : { onQuitAndStopAllSessions: quitAndStopAllSessionsFromUserCommand }
}

// Every caller waits for the saved rollout block so the launch's icon owner is decided once, correctly.
export function syncMacMenuBarIcon(showMenuBarIcon: boolean, onCreated?: () => void): void {
  void loadCachedRolloutConfig().then(() => {
    const options = process.platform === 'darwin' && !state.isServeMode && getSystemTrayOptions()
    if (options && !state.isQuitting) {
      setMacMenuBarIconVisible(showMenuBarIcon, { ...options, onCreated })
    }
  })
}

export function createSystemTrayDeferred(
  window: BrowserWindow,
  onCreated?: () => void
): () => void {
  let trayCreated = false
  return () => {
    if (trayCreated || window.isDestroyed() || state.isQuitting || !state.store) {
      return
    }
    trayCreated = true
    if (process.platform === 'darwin') {
      syncMacMenuBarIcon(state.store.getSettings().showMenuBarIcon !== false, onCreated)
      return
    }
    const options = getSystemTrayOptions()
    if (options && createSystemTray(options)) {
      onCreated?.()
    }
  }
}

export {
  sendOpenCrashReport,
  sendOpenFeatureTour,
  sendOpenSetupGuide,
  sendOpenWorktreePalette
} from './main-window-menu-overlays'
