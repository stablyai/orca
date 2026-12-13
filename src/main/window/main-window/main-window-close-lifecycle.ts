import { ipcMain, Menu, Notification, type BrowserWindow } from 'electron'
import { QUIT_RENDERER_ACK_TIMEOUT_MS } from '../../../shared/app-lifecycle/shutdown/quit-teardown-deadline'
import { translateMain } from '../../i18n/main-i18n'
import { canHideToSystemTray } from '../../tray/system-tray'
import { cancelPendingTrayClose, requestTrayClose } from './pending-tray-close'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { resolveWindowCloseAction } from './window-close-decision'
import type { CreateMainWindowOptions } from './main-window-contracts'
import type { MainWindowFocusLifecycle } from './main-window-focus-lifecycle'
import type { MainWindowStateLifecycle } from './main-window-state-lifecycle'
import { syncWindowChrome } from './main-window-visual-lifecycle'
import type { TitleBarOverlayColors } from '../presentation/window-title-bar-overlay'
import { consumeUserQuitWindowClose } from './user-quit-window-close'
import {
  getWindowCloseInFlight,
  settleRendererPreparationBeforeClose,
  setWindowCloseInFlight
} from '../renderer-relays/native-unload-coordinator'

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
  let quitRendererAckRequestId: number | null = null
  const rendererWebContents = mainWindow.webContents
  let quitRendererAckTimer: ReturnType<typeof setTimeout> | null = null
  const clearQuitRendererAckTimer = (): void => {
    quitRendererAckRequestId = null
    if (quitRendererAckTimer) {
      clearTimeout(quitRendererAckTimer)
      quitRendererAckTimer = null
    }
  }
  const armQuitRendererAckTimer = (requestId: number): void => {
    quitRendererAckRequestId = requestId
    if (quitRendererAckTimer) {
      return
    }
    // will-quit waits for window close; bound frozen-renderer acknowledgement so Quit remains usable.
    quitRendererAckTimer = setTimeout(() => {
      quitRendererAckTimer = null
      quitRendererAckRequestId = null
      if (mainWindow.isDestroyed()) {
        return
      }
      console.warn('[window] Renderer did not acknowledge quit; destroying unresponsive window')
      state.freezeBoundsOnQuit()
      mainWindow.destroy()
    }, QUIT_RENDERER_ACK_TIMEOUT_MS)
    quitRendererAckTimer.unref?.()
  }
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
    if (requestId === quitRendererAckRequestId) {
      clearQuitRendererAckTimer()
    }
  }

  // The renderer may already be waiting on a durable checkpoint.
  const sendCloseRequestAfterPreparation = (send: () => void): void => {
    const preparation = settleRendererPreparationBeforeClose(mainWindow.webContents)
    if (!preparation) {
      send()
      return
    }
    void preparation.then(() => {
      if (mainWindow.isDestroyed()) {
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

  const canMinimizeOnClose = (): boolean =>
    !mainWindow.isDestroyed() &&
    !focus.isRendererProcessGone() &&
    !(mainWindow.webContents.isCrashed?.() ?? false) &&
    opts?.getIsQuitting?.() !== true &&
    nativeSettings?.getSettings().minimizeToTrayOnClose === true

  const hideToTrayIfEnabled = (): boolean => {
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
    sendCloseRequestAfterPreparation(() => {
      const requestId = trackCloseRequest(isQuitting || userQuitClose)
      // User Quit on serve closes windows without quitting the host; still bound frozen-renderer acknowledgement.
      if (isQuitting || userQuitClose) {
        armQuitRendererAckTimer(requestId)
      }
      // The always-mounted App subscription can confirm even before a workspace exists (#5144).
      mainWindow.webContents.send('window:close-requested', {
        isQuitting,
        requestId
      })
    })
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
    clearQuitRendererAckTimer()
    console.warn('[window] Renderer exited during a close request; destroying window')
    state.freezeBoundsOnQuit()
    mainWindow.destroy()
  })
  // A veto cancels quit; resume bounds persistence for subsequent user resizing.
  const abortQuit = (): void => {
    setWindowCloseInFlight(rendererWebContents, null)
    state.resumeBoundsPersistence()
    clearQuitRendererAckTimer()
    opts?.onQuitAborted?.()
  }
  mainWindow.webContents.on('will-prevent-unload', () => {
    abortQuit()
    mainWindow.webContents.send('window:unload-prevented')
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
    if (opts?.getIsQuitting?.() === true) {
      abortQuit()
    }
  }

  const onConfirmClose = (): void => {
    cancelPendingTrayClose(mainWindow)
    setWindowCloseInFlight(rendererWebContents, null)
    clearQuitRendererAckTimer()
    windowCloseConfirmed = true
    if (!mainWindow.isDestroyed()) {
      mainWindow.close()
    }
  }
  const windowChromeChannel = 'ui:sync-window-chrome'
  const onSyncWindowChrome = (
    _event: Electron.IpcMainEvent,
    zoomFactor: number,
    colors?: TitleBarOverlayColors
  ): void => {
    const validColors = colors && typeof colors === 'object' ? colors : undefined
    syncWindowChrome(mainWindow, zoomFactor, validColors)
  }
  ipcMain.on(windowChromeChannel, onSyncWindowChrome)

  // Custom Windows/Linux controls replace hidden native titlebar buttons.
  const minimizeChannel = 'window:minimize'
  const onMinimize = (): void => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.minimize()
    }
  }
  const maximizeChannel = 'window:maximize'
  const onMaximize = (): void => {
    if (mainWindow.isDestroyed()) {
      return
    }
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize()
    } else {
      mainWindow.maximize()
    }
  }
  // Windows close from IPC can misfire; send the renderer close request directly.
  const requestCloseChannel = 'window:request-close'
  const onRequestClose = (): void => {
    if (mainWindow.isDestroyed()) {
      return
    }
    // Custom X bypasses native close; apply the tray guard here too.
    if (hideToTrayIfEnabled()) {
      return
    }
    sendCloseRequestAfterPreparation(() => {
      const requestId = trackCloseRequest(false)
      mainWindow.webContents.send('window:close-requested', { isQuitting: false, requestId })
    })
  }
  // Custom titlebar menu replaces Alt reveal of the hidden Windows/Linux menu.
  const popupMenuChannel = 'menu:popup'
  const onPopupMenu = (): void => {
    Menu.getApplicationMenu()?.popup({ window: mainWindow })
  }
  // Controls mount after the first maximize event; expose current state for their initial icon.
  const isMaximizedChannel = 'window:isMaximized'
  const onIsMaximized = (): boolean => {
    return !mainWindow.isDestroyed() && mainWindow.isMaximized()
  }
  ipcMain.on(minimizeChannel, onMinimize)
  ipcMain.on(maximizeChannel, onMaximize)
  ipcMain.on(requestCloseChannel, onRequestClose)
  ipcMain.on(popupMenuChannel, onPopupMenu)
  ipcMain.handle(isMaximizedChannel, onIsMaximized)

  ipcMain.on(confirmCloseChannel, onConfirmClose)
  ipcMain.on(closeRequestReceivedChannel, onCloseRequestReceived)
  ipcMain.on(closeCancelledChannel, onCloseCancelled)

  const dispose = (): void => {
    cancelPendingTrayClose(mainWindow)
    mainWindow.removeListener('restore', onReactivate)
    mainWindow.removeListener('focus', onReactivate)
    clearQuitRendererAckTimer()
    ipcMain.removeListener(windowChromeChannel, onSyncWindowChrome)
    ipcMain.removeListener(minimizeChannel, onMinimize)
    ipcMain.removeListener(maximizeChannel, onMaximize)
    ipcMain.removeListener(requestCloseChannel, onRequestClose)
    ipcMain.removeListener(popupMenuChannel, onPopupMenu)
    ipcMain.removeHandler(isMaximizedChannel)
    ipcMain.removeListener(confirmCloseChannel, onConfirmClose)
    ipcMain.removeListener(closeRequestReceivedChannel, onCloseRequestReceived)
    ipcMain.removeListener(closeCancelledChannel, onCloseCancelled)
  }
  return { dispose }
}
