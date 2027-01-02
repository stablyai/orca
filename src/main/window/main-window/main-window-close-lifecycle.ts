import { ipcMain, Notification, type BrowserWindow } from 'electron'
import { QUIT_RENDERER_ACK_TIMEOUT_MS } from '#shared/app-lifecycle/shutdown/quit-teardown-deadline'
import { translateMain } from '../../i18n/main-i18n'
import { canHideToSystemTray } from '../../tray/system-tray'
import { cancelPendingTrayClose, requestTrayClose } from './pending-tray-close'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import {
  ensureAppWindowChromeIpcInstalled,
  registerMainWindowRequestCloseHandler
} from '../app-window-chrome-ipc'
import { resolveWindowCloseAction } from './window-close-decision'
import type { CreateMainWindowOptions } from './main-window-contracts'
import type { MainWindowFocusLifecycle } from './main-window-focus-lifecycle'
import type { MainWindowStateLifecycle } from './main-window-state-lifecycle'
import { consumeUserQuitWindowClose } from './user-quit-window-close'
import {
  getWindowCloseInFlight,
  settleRendererPreparationBeforeClose,
  setWindowCloseInFlight
} from '../renderer-relays/native-unload-coordinator'
import { createQuitRendererAckWatchdog, quitAttemptCoordinator } from '../quit-attempt-coordinator'

export function installMainWindowCloseLifecycle(args: {
  focus: MainWindowFocusLifecycle
  mainWindow: BrowserWindow
  opts?: CreateMainWindowOptions
  rendererWebContentsId: number
  state: MainWindowStateLifecycle
  nativeSettings: NativeSettingsProjection | null
}): { dispose: () => void } {
  const { focus, mainWindow, opts, rendererWebContentsId, state, nativeSettings } = args
  // Renderer confirms save/process guards through window:confirm-close.
  let windowCloseConfirmed = false
  const confirmCloseChannel = 'window:confirm-close'
  const closeRequestReceivedChannel = 'window:close-request-received'
  const closeCancelledChannel = 'window:close-cancelled'
  let closeRequestSequence = 0
  let pendingQuitAttemptId: number | null = null
  const rendererWebContents = mainWindow.webContents
  let disposed = false
  // will-quit waits for window close; bound frozen-renderer acknowledgement so Quit remains usable.
  const quitAckWatchdog = createQuitRendererAckWatchdog({
    contents: rendererWebContents,
    onQuitAborted: opts?.onQuitAborted,
    timeoutMs: QUIT_RENDERER_ACK_TIMEOUT_MS,
    onTimeout: () => {
      if (disposed || mainWindow.isDestroyed()) {
        return
      }
      console.warn('[window] Renderer did not acknowledge quit; destroying unresponsive window')
      state.freezeBoundsOnQuit()
      mainWindow.destroy()
    }
  })
  let lastAcknowledgedRequestId = 0
  // First request of the tracked close; any later ack proves the page received that close.
  let trackedCloseFirstRequestId = 0
  const trackCloseRequest = (quitting: boolean): number => {
    const requestId = ++closeRequestSequence
    if (!getWindowCloseInFlight(rendererWebContents)) {
      trackedCloseFirstRequestId = requestId
    }
    setWindowCloseInFlight(rendererWebContents, { quitting })
    return requestId
  }
  const onCloseRequestReceived = (event: Electron.IpcMainEvent, requestId: unknown): void => {
    if (event.sender.id !== rendererWebContentsId) {
      return
    }
    if (typeof requestId === 'number' && requestId > lastAcknowledgedRequestId) {
      lastAcknowledgedRequestId = requestId
    }
    quitAckWatchdog.acknowledge(requestId)
  }

  // The renderer may already be waiting on a durable checkpoint.
  const sendCloseRequestAfterPreparation = (
    send: () => void,
    quitAttemptId: number | null = null
  ): void => {
    const preparation = settleRendererPreparationBeforeClose(mainWindow.webContents)
    if (!preparation) {
      send()
      return
    }
    void preparation.then(() => {
      if (disposed || mainWindow.isDestroyed()) {
        return
      }
      if (quitAttemptId !== null && !quitAttemptCoordinator.isAttemptActive(quitAttemptId)) {
        return
      }
      // A renderer that died during the reload cannot answer; reenter close through the gone-renderer bypass.
      if (focus.isRendererProcessGone() || (mainWindow.webContents.isCrashed?.() ?? false)) {
        mainWindow.close()
        return
      }
      send()
    })
  }

  const canMinimizeOnClose = (
    setting: 'minimizeToTrayOnClose' | 'minimizeToTaskbarOnClose' = 'minimizeToTrayOnClose'
  ): boolean =>
    !mainWindow.isDestroyed() &&
    !focus.isRendererProcessGone() &&
    !(mainWindow.webContents.isCrashed?.() ?? false) &&
    opts?.getIsQuitting?.() !== true &&
    nativeSettings?.getSettings()[setting] === true

  const hideToTrayIfEnabled = (): boolean => {
    if (process.platform === 'win32' && canMinimizeOnClose('minimizeToTaskbarOnClose')) {
      mainWindow.minimize()
      return true
    }
    if (!['win32', 'linux'].includes(process.platform) || !canMinimizeOnClose()) {
      cancelPendingTrayClose(mainWindow)
      return false
    }
    if (process.platform === 'linux') {
      requestTrayClose({
        window: mainWindow,
        probe: canHideToSystemTray,
        isDestroyed: () => mainWindow.isDestroyed(),
        isEligible: canMinimizeOnClose,
        close: () => mainWindow.close(),
        hide: hideWindowToTray,
        minimize: () => mainWindow.minimize()
      })
      return true
    }
    hideWindowToTray()
    return true
  }

  const hideWindowToTray = (): void => {
    mainWindow.hide()
    // Persist the one-time tray notice so later minimize actions stay quiet.
    if (nativeSettings && nativeSettings.getUI().trayMinimizeNoticeShown !== true) {
      try {
        new Notification({
          title: 'Orca',
          body: translateMain(
            'tray.minimizeNotice.body',
            'Orca is still running in the system tray'
          )
        }).show()
      } catch {
        // Notification is best-effort — never block hiding the window.
      }
      void nativeSettings.requestCoreWrite({
        kind: 'ui',
        updates: { trayMinimizeNoticeShown: true }
      })
    }
  }

  const onReactivate = (): void => cancelPendingTrayClose(mainWindow)
  mainWindow.on('restore', onReactivate)
  mainWindow.on('focus', onReactivate)

  mainWindow.on('close', (e) => {
    const userQuitClose = consumeUserQuitWindowClose(mainWindow)
    if (userQuitClose || windowCloseConfirmed || opts?.getIsQuitting?.()) {
      cancelPendingTrayClose(mainWindow)
    }
    // Alt+F4/programmatic closes need the same tray guard as the custom X.
    if (!windowCloseConfirmed && !userQuitClose && hideToTrayIfEnabled()) {
      e.preventDefault()
      return
    }
    const isRendererCrashed = mainWindow.webContents.isCrashed?.() ?? false
    // Only gone/crashed renderers can bypass confirmation; hung-but-live renderers must answer (#5787).
    const closeAction = resolveWindowCloseAction({
      windowCloseConfirmed,
      rendererProcessGone: focus.isRendererProcessGone(),
      isRendererCrashed
    })
    if (closeAction !== 'request-confirmation') {
      // Confirmed close reenters here; truly gone renderers cannot answer and must remain closable.
      if (closeAction === 'allow-confirmed') {
        windowCloseConfirmed = false
      }
      // Freeze remembered bounds before teardown resize/move/unmaximize events can overwrite them.
      state.freezeBoundsOnQuit()
      return
    }
    e.preventDefault()
    const isQuitting = opts?.getIsQuitting?.() ?? false
    const quitAttemptId = isQuitting ? quitAttemptCoordinator.beginAttempt() : null
    sendCloseRequestAfterPreparation(() => {
      if (quitAttemptId !== null && !quitAttemptCoordinator.isAttemptActive(quitAttemptId)) {
        return
      }
      pendingQuitAttemptId = quitAttemptId
      const requestId = trackCloseRequest(isQuitting || userQuitClose)
      // User Quit on serve closes windows without quitting the host; still bound frozen-renderer acknowledgement.
      if (isQuitting || userQuitClose) {
        quitAckWatchdog.arm(requestId, quitAttemptId)
      }
      // The always-mounted App subscription can confirm even before a workspace exists (#5144).
      mainWindow.webContents.send('window:close-requested', {
        isQuitting,
        requestId
      })
    }, quitAttemptId)
  })
  // A renderer that dies before confirming cannot answer; finish the close a gone renderer may bypass anyway.
  mainWindow.webContents.on('render-process-gone', () => {
    const close = getWindowCloseInFlight(rendererWebContents)
    if (!close || mainWindow.isDestroyed()) {
      return
    }
    setWindowCloseInFlight(rendererWebContents, null)
    // A page that never received an ordinary close (e.g. not yet subscribed after reload) was not closing.
    if (!close.quitting && lastAcknowledgedRequestId < trackedCloseFirstRequestId) {
      return
    }
    quitAckWatchdog.clear()
    console.warn('[window] Renderer exited during a close request; destroying window')
    state.freezeBoundsOnQuit()
    mainWindow.destroy()
  })
  // A veto cancels quit; resume bounds persistence for subsequent user resizing.
  const abortQuit = (): void => {
    setWindowCloseInFlight(rendererWebContents, null)
    state.resumeBoundsPersistence()
    quitAckWatchdog.clear()
    pendingQuitAttemptId = null
    windowCloseConfirmed = false
    opts?.onQuitAborted?.()
    quitAttemptCoordinator.abortAttempt()
  }
  const notifyUnloadPrevented = (): void => {
    if (!mainWindow.isDestroyed() && !rendererWebContents.isDestroyed()) {
      rendererWebContents.send('window:unload-prevented')
    }
  }
  const unregisterQuitParticipant = quitAttemptCoordinator.registerParticipant({
    onQuitAttemptAborted: (attemptId) => {
      quitAckWatchdog.clearIfQuitAttempt()
      // Another window kept the app open; this one may still be asking about its own files.
      if (pendingQuitAttemptId === attemptId) {
        notifyUnloadPrevented()
      }
      if (pendingQuitAttemptId !== null && getWindowCloseInFlight(rendererWebContents)?.quitting) {
        setWindowCloseInFlight(rendererWebContents, null)
      }
      windowCloseConfirmed = false
      state.resumeBoundsPersistence()
      focus.notifyQuitAborted()
    }
  })
  mainWindow.webContents.on('will-prevent-unload', () => {
    abortQuit()
    notifyUnloadPrevented()
  })
  // Renderer prompts never reach will-prevent-unload. IPC is ordered, so a cancel before the newest ack is stale.
  const onCloseCancelled = (event: Electron.IpcMainEvent): void => {
    if (
      event.sender.id !== rendererWebContentsId ||
      lastAcknowledgedRequestId !== closeRequestSequence
    ) {
      return
    }
    setWindowCloseInFlight(rendererWebContents, null)
    pendingQuitAttemptId = null
    if (opts?.getIsQuitting?.() === true) {
      abortQuit()
    }
  }

  const onConfirmClose = (event: Electron.IpcMainEvent): void => {
    if (event.sender.id !== rendererWebContentsId) {
      return
    }
    cancelPendingTrayClose(mainWindow)
    setWindowCloseInFlight(rendererWebContents, null)
    quitAckWatchdog.clear()
    const confirmQuitAttemptId = pendingQuitAttemptId
    pendingQuitAttemptId = null
    if (
      confirmQuitAttemptId !== null &&
      !quitAttemptCoordinator.isAttemptActive(confirmQuitAttemptId)
    ) {
      notifyUnloadPrevented()
      return
    }
    windowCloseConfirmed = true
    if (!mainWindow.isDestroyed()) {
      mainWindow.close()
    }
  }
  ensureAppWindowChromeIpcInstalled()
  // Windows close from IPC can misfire; send the renderer close request directly for the main window.
  const unregisterMainRequestClose = registerMainWindowRequestCloseHandler(
    rendererWebContentsId,
    () => {
      if (mainWindow.isDestroyed()) {
        return
      }
      // Custom X bypasses native close; apply the tray guard here too.
      if (hideToTrayIfEnabled()) {
        return
      }
      sendCloseRequestAfterPreparation(() => {
        pendingQuitAttemptId = null
        const requestId = trackCloseRequest(false)
        mainWindow.webContents.send('window:close-requested', { isQuitting: false, requestId })
      })
    }
  )

  ipcMain.on(confirmCloseChannel, onConfirmClose)
  ipcMain.on(closeRequestReceivedChannel, onCloseRequestReceived)
  ipcMain.on(closeCancelledChannel, onCloseCancelled)

  const dispose = (): void => {
    disposed = true
    unregisterQuitParticipant()
    cancelPendingTrayClose(mainWindow)
    mainWindow.removeListener('restore', onReactivate)
    mainWindow.removeListener('focus', onReactivate)
    quitAckWatchdog.clear()
    unregisterMainRequestClose()
    ipcMain.removeListener(confirmCloseChannel, onConfirmClose)
    ipcMain.removeListener(closeRequestReceivedChannel, onCloseRequestReceived)
    ipcMain.removeListener(closeCancelledChannel, onCloseCancelled)
  }
  return { dispose }
}
