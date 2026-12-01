import {
  app,
  clipboard,
  dialog,
  type BrowserWindow,
  type MessageBoxOptions,
  type MessageBoxReturnValue,
  type WebContents
} from 'electron'
import { isNativeBrowserPopupWindow } from '../../browser/guest-lifecycle/popups/presentation/native-browser-popup-windows'
import type { UpdateCheckOptions } from '../../../shared/updater/update-status-types'
import type { AppMenuQuitHandlers } from '../../menu/app-menu-quit-item'
import type { createWebContentsTimedFlag } from './web-contents-timed-flag'
import { recordCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/crash-breadcrumb-store'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { isQuittingForUpdate, loadUpdaterService } from '../../updater/updater-service-slot'
import {
  createSystemTray,
  setMacMenuBarIconVisible,
  type SystemTrayOptions
} from '../../tray/system-tray'
import { loadCachedRolloutConfig } from '../../updater/rollout/rollout-flags'
import { ensureAutoUpdaterConfigured } from '../../updater/lifecycle/main-window-updater'
import { acceptUserForegroundRequest } from '../../window/activation/foreground-activation-policy'
import {
  focusExistingMainWindow,
  safelyRevealWindow
} from '../../window/activation/focus-existing-window'
import { mainProcessState as state } from '../main-process-state'
import { quitTeardownStartGate } from '../quit/quit-teardown-start-gate'
import { getDashboardPopoutWindow } from '../../window/dashboard-popout-window'
import { getWorkspaceSpaceWindow } from '../../window/workspace-space-window'
import { markUserQuitWindowClose } from '../../window/main-window/user-quit-window-close'
import { loadMainWindow } from '../../window/createMainWindow'
import {
  describeInstallDirAclPoison,
  isBlockingInstallDirAclRepairInFlight
} from '../windows-install-permissions/windows-install-dir-acl-recovery'
import {
  presentRendererRecoveryPrompt,
  type RendererRecoveryPromptFailure
} from '../../window/renderer-recovery/renderer-recovery-prompt'
import { probeRendererLaunchCapacity } from '../../window/renderer-recovery/renderer-launch-failure-probe'
import {
  confirmQuitAndStopAllSessions,
  explainStopAllSessionsUnavailable
} from '../quit/quit-and-stop-all-sessions-prompt'
import { isHoldingForNewerProtocolDaemon } from '../../daemon/providers/routing/daemon-newer-protocol-hold'
import { getDaemonProvider } from '../../daemon/providers/lifecycle/daemon-provider-state'
import type { MainWindowOpenOptions } from '../../window/main-window/main-window-contracts'
import type { DesktopActivationRequest } from '../serve-launch/serve-desktop-activation'

// Inject the opener to avoid an actions/lifecycle import cycle.
let openWindow: (options?: MainWindowOpenOptions) => BrowserWindow | Promise<BrowserWindow>
export function setMainWindowOpener(
  opener: (options?: MainWindowOpenOptions) => BrowserWindow | Promise<BrowserWindow>
): void {
  openWindow = opener
}

export function focusExistingWindow(request: DesktopActivationRequest = {}): void {
  focusExistingMainWindow({
    app,
    background: request.background === true,
    getWindow: () => state.mainWindow,
    openWindow,
    // Repair rewrites renderer DACLs; second-click activation during a blank launch must wait for the gated opener.
    // A window opened after committed quit teardown binds to dying services and hangs the exit (#37625).
    canOpenWindow: () =>
      !isBlockingInstallDirAclRepairInFlight() && !quitTeardownStartGate.hasStarted(),
    warn: console.warn
  })
}

export function showMainWindowFromTray(): void {
  // A tray click is the user asking for the window, including after a background launch hid it.
  acceptUserForegroundRequest()
  if (state.mainWindow && !state.mainWindow.isDestroyed()) {
    safelyRevealWindow(state.mainWindow)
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
  showMainWindowFromTray()
  const targetWindow = state.mainWindow && !state.mainWindow.isDestroyed() ? state.mainWindow : null
  if (!targetWindow) {
    return false
  }
  pending.mark(targetWindow.webContents.id, durationMs)
  targetWindow.webContents.send(channel)
  return true
}

export function openSettingsFromSystemMenu(): void {
  if (
    sendOneShotToMainWindow('ui:openSettings', state.pendingOpenSettings, Number.POSITIVE_INFINITY)
  ) {
    recordCrashBreadcrumb('settings_opened')
  }
}

/** On serve, user Quit closes desktop windows while paired clients keep the server (#15537); signals/supervisor/updates still quit the process. */
export function quitFromUserCommand(): void {
  if (state.isServeMode) {
    // Offscreen automation windows belong to the runtime and must survive desktop-window close.
    for (const window of [state.mainWindow, getDashboardPopoutWindow()]) {
      if (window && !window.isDestroyed()) {
        if (window === state.mainWindow) {
          markUserQuitWindowClose(window)
        }
        window.close()
      }
    }
    return
  }
  state.isQuitting = true
  app.quit()
}

export function quitFromSystemTray(): void {
  if (state.mainWindow && !state.mainWindow.isDestroyed()) {
    showMainWindowFromTray()
  }
  quitFromUserCommand()
}

// Why bounded: a renderer that never pulls the request must not stop sessions on a later reload.
const QUIT_AND_STOP_ALL_SESSIONS_REQUEST_TTL_MS = 30_000
let quitAndStopAllSessionsConfirming = false
// The renderer that consumed the request; only it may then ask main to quit.
let stoppingAllSessionsWebContentsId: number | null = null

function showMessageBoxOnMainWindow(options: MessageBoxOptions): Promise<MessageBoxReturnValue> {
  const window = state.mainWindow && !state.mainWindow.isDestroyed() ? state.mainWindow : undefined
  return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options)
}

/**
 * Quit Completely (app menu, tray): after confirmation the renderer runs Settings'
 * Kill all sessions, then asks main to quit. The renderer does the work because Kill all also
 * retires the tabs, so nothing reopens or resumes them on next launch.
 */
export function quitAndStopAllSessionsFromUserCommand(): void {
  // Why: under orca serve a user Quit only closes the windows (#15537), so this would never quit.
  if (state.isServeMode || quitAndStopAllSessionsConfirming) {
    return
  }
  quitAndStopAllSessionsConfirming = true
  // Why reveal first: the dialog is a sheet on this window, invisible while it is minimized or hidden.
  if (state.mainWindow && !state.mainWindow.isDestroyed()) {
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
  quitFromSystemTray()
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
      showMainWindowFromTray()
      runUserInitiatedUpdateCheck()
    },
    onQuit: quitFromSystemTray,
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

function resolveMenuTargetRenderer(targetWindow?: BrowserWindow | null): WebContents | undefined {
  const invokingWindow = targetWindow && !targetWindow.isDestroyed() ? targetWindow : undefined
  const isCompanion =
    invokingWindow &&
    (invokingWindow === getDashboardPopoutWindow() || invokingWindow === getWorkspaceSpaceWindow())
  if (invokingWindow && !isCompanion && !isNativeBrowserPopupWindow(invokingWindow)) {
    return invokingWindow.webContents
  }
  const mainWindow = state.mainWindow
  if (!mainWindow || mainWindow.isDestroyed()) {
    return undefined
  }
  // Why: companion windows, browser popups, and windowless menu clicks need the main window.
  safelyRevealWindow(mainWindow)
  return mainWindow.webContents
}

export function sendOpenFeatureTour(targetWindow?: BrowserWindow | null): void {
  resolveMenuTargetRenderer(targetWindow)?.send('ui:openFeatureTour')
}

export function sendOpenSetupGuide(targetWindow?: BrowserWindow | null): void {
  resolveMenuTargetRenderer(targetWindow)?.send('ui:openSetupGuide')
}

export function sendOpenCrashReport(targetWindow?: BrowserWindow | null): void {
  resolveMenuTargetRenderer(targetWindow)?.send('ui:openCrashReport')
}

export function sendOpenWorktreePalette(targetWindow?: BrowserWindow | null): void {
  resolveMenuTargetRenderer(targetWindow)?.send('ui:toggleWorktreePalette', { openOnly: true })
}

// After automatic recovery stops, only main-process dialogs can offer retry/quit on a blank window.
export async function showRendererRecoveryPrompt(
  recentRecoveryCount: number,
  failure?: RendererRecoveryPromptFailure,
  retry?: () => void,
  availableCommitMB?: number
): Promise<void> {
  await presentRendererRecoveryPrompt({
    recentRecoveryCount,
    ...(failure ? { failure } : {}),
    ...(availableCommitMB === undefined ? {} : { availableCommitMB }),
    isQuitting: () => state.isQuitting,
    diagnose: describeInstallDirAclPoison,
    probeLaunchCapacity: () => probeRendererLaunchCapacity(),
    showMessageBox: showMessageBoxOnMainWindow,
    copyToClipboard: (text) => clipboard.writeText(text),
    reload: () => {
      if (!state.mainWindow || state.mainWindow.isDestroyed()) {
        return
      }
      recordDurableCrashBreadcrumb('renderer_recovery_manual_retry')
      // Keep the breaker open after manual retry; watchdog stalled retries so the default Reload cannot return users to a silent hang.
      if (retry) {
        retry()
        return
      }
      loadMainWindow(state.mainWindow)
    },
    quit: quitFromUserCommand
  })
}
