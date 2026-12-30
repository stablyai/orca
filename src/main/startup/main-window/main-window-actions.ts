import {
  app,
  dialog,
  webContents,
  type BrowserWindow,
  type MessageBoxOptions,
  type MessageBoxReturnValue
} from 'electron'
import { isDesktopCoreOwnerBackend } from '#shared/backend/desktop-core-owner-switch'
import type { UpdateCheckOptions } from '../../../shared/updater/update-status-types'
import type { AppMenuQuitHandlers } from '../../menu/app-menu-quit-item'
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
import {
  focusExistingMainWindow,
  safelyRevealWindow
} from '../../window/activation/focus-existing-window'
import { acceptUserForegroundRequest } from '../../window/activation/foreground-activation-policy'
import { isWindowShownAndVisible } from '../../window/visibility/main-window-visibility'
import { mainProcessState as state } from '../main-process-state'
import { registerRendererDocumentNavigation } from '../../window/security/renderer-document-navigation'
import { appWindows, mainWindow } from '../../window/app-window-registry'
import { quitTeardownStartGate } from '../../host/quit-teardown-start-gate'
import { markUserQuitWindowClose } from '../../window/main-window/user-quit-window-close'
import { isBlockingInstallDirAclRepairInFlight } from '../windows-install-permissions/windows-install-dir-acl-recovery'
import type { MainWindowOpenOptions } from '../../window/main-window/main-window-contracts'
import type { DesktopActivationRequest } from '../serve-launch/serve-desktop-activation'
import type { OpenInMainWindowRequest } from '../../../shared/window-ownership/main-window-view-request'
import { setAppWindowOpenSettingsHandler } from '../../window/app-window-chrome-ipc'
import { setSelectWorkspaceMainWindowOpener } from '../../window/ownership/workspace-selection'
import { loadCachedRolloutConfig } from '../../updater/rollout/rollout-flags'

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
    open: (options) => openWindow({ revealInBackground: options?.inBackground })
  })
}

// Not isQuittingForUpdate: preflight and deferred staging can abort or stall with the app still in use.
const isWindowRevealBlocked = (): boolean =>
  isNativeUpdateInstallUnderWay() || quitTeardownStartGate.hasStarted()

export function focusExistingWindow(request: DesktopActivationRequest = {}): void {
  if (request.userLaunch && !isWindowRevealBlocked()) {
    acceptUserForegroundRequest()
  }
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

function openMainWindowFromTray(): void {
  if (!isWindowRevealBlocked()) {
    acceptUserForegroundRequest()
    showMainWindowFromTray()
  }
}

async function ensureMainWindowForUserAction(): Promise<{
  window: BrowserWindow
  created: boolean
} | null> {
  if (isWindowRevealBlocked()) {
    return null
  }
  const existing = mainWindow()
  if (existing) {
    safelyRevealWindow(existing)
    return !existing.isDestroyed() && !existing.webContents.isDestroyed()
      ? { window: existing, created: false }
      : null
  }
  if (isQuittingForUpdate() || isBlockingInstallDirAclRepairInFlight()) {
    return null
  }
  try {
    const window = await openWindow()
    return !window.isDestroyed() && !window.webContents.isDestroyed()
      ? { window, created: true }
      : null
  } catch (error: unknown) {
    console.warn('[window] Failed to open main window', error)
    return null
  }
}

// The renderer pulls pending requests after subscribing, independently of page load.
const viewListeners = new WeakMap<Electron.WebContents, boolean>()

/** Shows or opens the main window and routes an app-wide view (Settings, Tasks, Automations, etc.) to it. */
export async function openAppViewInMainWindow(request: OpenInMainWindowRequest): Promise<boolean> {
  const ready = await ensureMainWindowForUserAction()
  if (!ready) {
    return false
  }
  const { window: target, created } = ready
  const webContentsId = target.webContents.id
  if (
    request.view === 'app-update'
      ? !viewListeners.get(target.webContents)
      : created || target.webContents.isLoadingMainFrame()
  ) {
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
  const contents = webContents.fromId(webContentsId)
  if (contents && !viewListeners.has(contents)) {
    registerRendererDocumentNavigation(contents, () => {
      viewListeners.set(contents, false)
      return () => {
        viewListeners.set(contents, true)
        const pending = state.pendingOpenMainView.consume(webContentsId)
        if (pending) {
          contents.send('ui:openMainView', pending)
        }
      }
    })
  }
  if (contents) {
    viewListeners.set(contents, true)
  }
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

export function quitFromSystemTray(): void {
  if (mainWindow()) {
    showMainWindowFromTray()
  }
  quitFromUserCommand()
}

// Why bounded: a renderer that never pulls the request must not stop sessions on a later reload.
const QUIT_AND_STOP_ALL_SESSIONS_REQUEST_TTL_MS = 30_000
let quitAndStopAllSessionsConfirming = false
// The renderer that consumed the request; only it may then ask main to quit.
let stoppingAllSessionsWebContentsId: number | null = null
let pendingQuitAndStopAllSessionsIncarnation: string | null = null
let stoppingAllSessionsIncarnation: string | null = null
let detachStopAllRendererWatch: (() => void) | null = null

export type BackendTrayAndQuitBridge = {
  whenTraySettingsReady(create: () => void): void
  canStopAllSessions(): Promise<{ allowed: boolean; incarnation: string | null }>
  confirmNoDaemonSessionsRemain(expectedIncarnation: string | null): Promise<boolean>
}

let backendTrayAndQuitBridge: BackendTrayAndQuitBridge | null = null

export function setBackendTrayAndQuitBridge(bridge: BackendTrayAndQuitBridge | null): void {
  backendTrayAndQuitBridge = bridge
}

function clearStopAllRendererWatch(): void {
  detachStopAllRendererWatch?.()
  detachStopAllRendererWatch = null
}

function watchStopAllRenderer(webContentsId: number, includeNavigation: boolean): void {
  clearStopAllRendererWatch()
  if (!backendTrayAndQuitBridge || typeof webContents?.fromId !== 'function') {
    return
  }
  const wc = webContents.fromId(webContentsId)
  if (!wc || wc.isDestroyed?.()) {
    return
  }
  const invalidate = (): void => {
    invalidatePendingQuitAndStopAllSessions()
  }
  const onStartLoading = (): void => {
    if (wc.isLoadingMainFrame?.()) {
      invalidate()
    }
  }
  wc.on('render-process-gone', invalidate)
  wc.on('destroyed', invalidate)
  if (includeNavigation) {
    wc.on('did-start-loading', onStartLoading)
  }
  detachStopAllRendererWatch = () => {
    wc.off?.('render-process-gone', invalidate)
    wc.off?.('destroyed', invalidate)
    if (includeNavigation) {
      wc.off?.('did-start-loading', onStartLoading)
    }
  }
}

export function invalidatePendingQuitAndStopAllSessions(): void {
  state.pendingQuitAndStopAllSessions.clear()
  pendingQuitAndStopAllSessionsIncarnation = null
  stoppingAllSessionsWebContentsId = null
  stoppingAllSessionsIncarnation = null
  clearStopAllRendererWatch()
}

async function checkCanStopAllSessions(): Promise<{
  allowed: boolean
  incarnation: string | null
}> {
  if (isDesktopCoreOwnerBackend() && !state.isServeMode) {
    return backendTrayAndQuitBridge
      ? backendTrayAndQuitBridge.canStopAllSessions()
      : { allowed: false, incarnation: null }
  }
  const { canStopAllSessions } = await import('../../ipc/pty/ipc/pty-management')
  return { allowed: await canStopAllSessions(), incarnation: null }
}

export function showMessageBoxOnMainWindow(
  options: MessageBoxOptions
): Promise<MessageBoxReturnValue> {
  const window = mainWindow()
  return isWindowShownAndVisible(window)
    ? dialog.showMessageBox(window, options)
    : dialog.showMessageBox(options)
}

// The renderer retires tabs along with their sessions so they won't reopen on the next launch.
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
  void (async () => {
    const [initialCheck, prompt] = await Promise.all([
      checkCanStopAllSessions(),
      import('../quit/quit-and-stop-all-sessions-prompt')
    ])
    const ask = initialCheck.allowed
      ? prompt.confirmQuitAndStopAllSessions
      : prompt.explainStopAllSessionsUnavailable
    if (!(await ask(showMessageBoxOnMainWindow))) {
      return
    }
    const ready = await ensureMainWindowForUserAction()
    if (!ready) {
      console.warn('[quit] Quit Completely confirmed, but no main window could take the request')
      return
    }
    const confirmedCheck = await checkCanStopAllSessions()
    if (!confirmedCheck.allowed || confirmedCheck.incarnation !== initialCheck.incarnation) {
      await prompt.explainStopAllSessionsUnavailable(showMessageBoxOnMainWindow)
      return
    }
    pendingQuitAndStopAllSessionsIncarnation = initialCheck.incarnation
    state.pendingQuitAndStopAllSessions.mark(
      ready.window.webContents.id,
      QUIT_AND_STOP_ALL_SESSIONS_REQUEST_TTL_MS
    )
    watchStopAllRenderer(ready.window.webContents.id, false)
    ready.window.webContents.send('ui:quitAndStopAllSessions')
  })()
    .catch((error) => console.error('[quit] Quit Completely failed:', error))
    .finally(() => {
      quitAndStopAllSessionsConfirming = false
    })
}

/** Keep the original owner even across reconnects so a stale request fails once in the renderer. */
export function consumeQuitAndStopAllSessionsRequest(
  senderWebContentsId: number
): boolean | { backendIncarnation: string } {
  const requested = state.pendingQuitAndStopAllSessions.matches(senderWebContentsId, {
    consume: true
  })
  if (requested) {
    stoppingAllSessionsWebContentsId = senderWebContentsId
    stoppingAllSessionsIncarnation = pendingQuitAndStopAllSessionsIncarnation
    pendingQuitAndStopAllSessionsIncarnation = null
    watchStopAllRenderer(senderWebContentsId, true)
    if (stoppingAllSessionsIncarnation) {
      return { backendIncarnation: stoppingAllSessionsIncarnation }
    }
  }
  return requested
}

/** The renderer that consumed the request stopped every session; quit unless the daemon still lists one. */
export async function quitAfterRendererStoppedAllSessions(
  senderWebContentsId: number,
  backendIncarnation?: string
): Promise<boolean> {
  if (
    stoppingAllSessionsWebContentsId !== senderWebContentsId ||
    stoppingAllSessionsIncarnation !== (backendIncarnation ?? null)
  ) {
    return false
  }
  const expectedIncarnation = stoppingAllSessionsIncarnation
  stoppingAllSessionsWebContentsId = null
  stoppingAllSessionsIncarnation = null
  clearStopAllRendererWatch()
  const confirmed =
    isDesktopCoreOwnerBackend() && !state.isServeMode
      ? backendTrayAndQuitBridge
        ? await backendTrayAndQuitBridge.confirmNoDaemonSessionsRemain(expectedIncarnation)
        : false
      : await (await import('../../ipc/pty/ipc/pty-management')).confirmNoDaemonSessionsRemain()
  if (!confirmed) {
    console.warn('[quit] A terminal session is still listed after Kill all; staying open')
    return false
  }
  // Why reveal: the window may have been hidden while Kill all ran, and a quit-time save prompt must show.
  quitFromSystemTray()
  return true
}

export function runUserInitiatedUpdateCheck(options?: UpdateCheckOptions): void {
  void import('../../updater/lifecycle/main-window-updater')
    .then(({ ensureAutoUpdaterConfigured }) => ensureAutoUpdaterConfigured())
    .then(() => loadUpdaterService())
    .then((updaterService) => updaterService.checkForUpdatesFromMenu(options))
    .catch((error: unknown) => {
      console.warn('[updater] menu update check failed:', error)
    })
}

export function getSystemTrayOptions(): SystemTrayOptions | null {
  const settingsSource = state.store ?? state.nativeSettings
  if (!settingsSource) {
    return null
  }
  const settings = settingsSource.getSettings()
  return {
    appIcon: settings.appIcon,
    isDevInstance: state.devInstanceIdentity?.isDev ?? false,
    devInstanceLabel: state.devInstanceIdentity?.devLabel ?? null,
    installId: settings.telemetry?.installId ?? null,
    onOpen: openMainWindowFromTray,
    onOpenSettings: openSettingsFromSystemMenu,
    onCheckForUpdates: () => {
      if (isWindowRevealBlocked()) {
        return
      }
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
      const settingsSource = state.store ? null : state.nativeSettings
      const visible = settingsSource
        ? settingsSource.getSettings().showMenuBarIcon !== false
        : showMenuBarIcon
      setMacMenuBarIconVisible(visible, { ...options, onCreated })
    }
  })
}

export function createSystemTrayDeferred(
  window: BrowserWindow,
  onCreated?: () => void
): () => void {
  let trayCreated = false
  const createNow = (): void => {
    if (trayCreated || window.isDestroyed() || state.isQuitting) {
      return
    }
    const settingsSource = state.store ?? state.nativeSettings
    if (!settingsSource) {
      return
    }
    trayCreated = true
    if (process.platform === 'darwin') {
      syncMacMenuBarIcon(settingsSource.getSettings().showMenuBarIcon !== false, onCreated)
      return
    }
    const options = getSystemTrayOptions()
    if (options && createSystemTray(options)) {
      onCreated?.()
    }
  }
  return () => {
    if (trayCreated || window.isDestroyed() || state.isQuitting) {
      return
    }
    if (!state.store && isDesktopCoreOwnerBackend() && !state.isServeMode) {
      backendTrayAndQuitBridge?.whenTraySettingsReady(createNow)
      return
    }
    createNow()
  }
}

export {
  sendOpenCrashReport,
  sendOpenFeatureTour,
  sendOpenSetupGuide,
  sendOpenWorktreePalette
} from './main-window-menu-overlays'
