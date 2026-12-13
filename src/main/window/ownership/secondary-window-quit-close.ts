import { ipcMain, type BrowserWindow, type Event, type IpcMainEvent } from 'electron'
import { QUIT_RENDERER_ACK_TIMEOUT_MS } from '../../../shared/app-lifecycle/shutdown/quit-teardown-deadline'
import { resolveWindowCloseAction } from '../main-window/window-close-decision'
import {
  getWindowCloseInFlight,
  settleRendererPreparationBeforeClose,
  setWindowCloseInFlight
} from '../renderer-relays/native-unload-coordinator'

export type SecondaryWindowQuitCloseController = {
  handleQuitClose(event: Event): void
  dispose(): void
}

export function installSecondaryWindowQuitCloseLifecycle(args: {
  readonly window: BrowserWindow
  readonly isQuitting: () => boolean
  readonly onQuitAborted?: () => void
}): SecondaryWindowQuitCloseController {
  const { window, isQuitting, onQuitAborted } = args
  const rendererWebContents = window.webContents
  const rendererWebContentsId = rendererWebContents.id
  const confirmCloseChannel = 'window:confirm-close'
  const closeRequestReceivedChannel = 'window:close-request-received'
  const closeCancelledChannel = 'window:close-cancelled'

  let quitCloseConfirmed = false
  let rendererProcessGone = false
  let closeRequestSequence = 0
  let lastAcknowledgedRequestId = 0
  let quitRendererAckRequestId: number | null = null
  let quitRendererAckTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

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
      if (disposed || window.isDestroyed() || !isQuitting()) {
        return
      }
      console.warn(
        '[window] Secondary renderer did not acknowledge quit; destroying unresponsive window'
      )
      window.destroy()
    }, QUIT_RENDERER_ACK_TIMEOUT_MS)
    quitRendererAckTimer.unref?.()
  }

  const abortQuit = (): void => {
    setWindowCloseInFlight(rendererWebContents, null)
    clearQuitRendererAckTimer()
    quitCloseConfirmed = false
    onQuitAborted?.()
  }

  const sendQuitCloseRequest = (): void => {
    if (disposed || window.isDestroyed() || rendererWebContents.isDestroyed() || !isQuitting()) {
      return
    }
    if (rendererProcessGone || (rendererWebContents.isCrashed?.() ?? false)) {
      window.close()
      return
    }
    const requestId = ++closeRequestSequence
    setWindowCloseInFlight(rendererWebContents, { quitting: true })
    armQuitRendererAckTimer(requestId)
    rendererWebContents.send('window:close-requested', {
      isQuitting: true,
      requestId
    })
  }

  const handleQuitClose = (event: Event): void => {
    const isRendererCrashed =
      rendererWebContents.isDestroyed() || (rendererWebContents.isCrashed?.() ?? false)
    const closeAction = resolveWindowCloseAction({
      windowCloseConfirmed: quitCloseConfirmed,
      rendererProcessGone,
      isRendererCrashed
    })
    if (closeAction !== 'request-confirmation') {
      if (closeAction === 'allow-confirmed') {
        quitCloseConfirmed = false
      }
      return
    }
    event.preventDefault()
    const preparation = settleRendererPreparationBeforeClose(rendererWebContents)
    if (!preparation) {
      sendQuitCloseRequest()
      return
    }
    void preparation.then(() => {
      sendQuitCloseRequest()
    })
  }

  const onCloseRequestReceived = (event: IpcMainEvent, requestId: unknown): void => {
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

  const onConfirmClose = (event: IpcMainEvent): void => {
    if (event.sender.id !== rendererWebContentsId) {
      return
    }
    setWindowCloseInFlight(rendererWebContents, null)
    clearQuitRendererAckTimer()
    if (!isQuitting() || window.isDestroyed()) {
      return
    }
    quitCloseConfirmed = true
    window.close()
  }

  const onCloseCancelled = (event: IpcMainEvent): void => {
    if (
      event.sender.id !== rendererWebContentsId ||
      closeRequestSequence === 0 ||
      lastAcknowledgedRequestId !== closeRequestSequence
    ) {
      return
    }
    setWindowCloseInFlight(rendererWebContents, null)
    if (isQuitting()) {
      abortQuit()
    }
  }

  const onRenderProcessGone = (): void => {
    rendererProcessGone = true
    const close = getWindowCloseInFlight(rendererWebContents)
    if (!close?.quitting || !isQuitting() || window.isDestroyed()) {
      return
    }
    setWindowCloseInFlight(rendererWebContents, null)
    clearQuitRendererAckTimer()
    console.warn('[window] Secondary renderer exited during a quit request; destroying window')
    window.destroy()
  }

  const onDidFinishLoad = (): void => {
    rendererProcessGone = false
  }

  const onWillPreventUnload = (): void => {
    abortQuit()
    if (!window.isDestroyed() && !rendererWebContents.isDestroyed()) {
      rendererWebContents.send('window:unload-prevented')
    }
  }

  const hasIpcMain = typeof ipcMain?.on === 'function'
  if (hasIpcMain) {
    ipcMain.on(confirmCloseChannel, onConfirmClose)
    ipcMain.on(closeRequestReceivedChannel, onCloseRequestReceived)
    ipcMain.on(closeCancelledChannel, onCloseCancelled)
  }
  rendererWebContents.on('render-process-gone', onRenderProcessGone)
  rendererWebContents.on('did-finish-load', onDidFinishLoad)
  rendererWebContents.on('will-prevent-unload', onWillPreventUnload)

  const dispose = (): void => {
    if (disposed) {
      return
    }
    disposed = true
    clearQuitRendererAckTimer()
    setWindowCloseInFlight(rendererWebContents, null)
    if (hasIpcMain && typeof ipcMain?.removeListener === 'function') {
      ipcMain.removeListener(confirmCloseChannel, onConfirmClose)
      ipcMain.removeListener(closeRequestReceivedChannel, onCloseRequestReceived)
      ipcMain.removeListener(closeCancelledChannel, onCloseCancelled)
    }
    if (typeof rendererWebContents.removeListener === 'function') {
      rendererWebContents.removeListener('render-process-gone', onRenderProcessGone)
      rendererWebContents.removeListener('did-finish-load', onDidFinishLoad)
      rendererWebContents.removeListener('will-prevent-unload', onWillPreventUnload)
    }
  }

  window.once('closed', dispose)
  return { handleQuitClose, dispose }
}
