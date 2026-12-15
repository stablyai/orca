import { ipcMain, type BrowserWindow, type Event, type IpcMainEvent } from 'electron'
import { QUIT_RENDERER_ACK_TIMEOUT_MS } from '../../../shared/app-lifecycle/shutdown/quit-teardown-deadline'
import { resolveWindowCloseAction } from '../main-window/window-close-decision'
import { createQuitRendererAckWatchdog, quitAttemptCoordinator } from '../quit-attempt-coordinator'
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
  let pendingQuitAttemptId: number | null = null
  let disposed = false

  // will-quit waits for window close; bound frozen-renderer acknowledgement so Quit remains usable.
  const quitAckWatchdog = createQuitRendererAckWatchdog({
    timeoutMs: QUIT_RENDERER_ACK_TIMEOUT_MS,
    onTimeout: () => {
      if (disposed || window.isDestroyed() || !isQuitting()) {
        return
      }
      console.warn(
        '[window] Secondary renderer did not acknowledge quit; destroying unresponsive window'
      )
      window.destroy()
    }
  })

  const abortQuit = (): void => {
    setWindowCloseInFlight(rendererWebContents, null)
    quitAckWatchdog.clear()
    quitCloseConfirmed = false
    pendingQuitAttemptId = null
    onQuitAborted?.()
    quitAttemptCoordinator.abortAttempt()
  }

  const unregisterQuitParticipant = quitAttemptCoordinator.registerParticipant({
    onQuitAttemptAborted: () => {
      quitAckWatchdog.clear()
      setWindowCloseInFlight(rendererWebContents, null)
      quitCloseConfirmed = false
    }
  })

  const sendQuitCloseRequest = (attemptId: number): void => {
    if (
      disposed ||
      window.isDestroyed() ||
      rendererWebContents.isDestroyed() ||
      !isQuitting() ||
      !quitAttemptCoordinator.isAttemptActive(attemptId)
    ) {
      return
    }
    if (rendererProcessGone || (rendererWebContents.isCrashed?.() ?? false)) {
      window.close()
      return
    }
    pendingQuitAttemptId = attemptId
    const requestId = ++closeRequestSequence
    setWindowCloseInFlight(rendererWebContents, { quitting: true })
    quitAckWatchdog.arm(requestId, attemptId)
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
    const attemptId = quitAttemptCoordinator.beginAttempt()
    const preparation = settleRendererPreparationBeforeClose(rendererWebContents)
    if (!preparation) {
      sendQuitCloseRequest(attemptId)
      return
    }
    void preparation.then(() => {
      sendQuitCloseRequest(attemptId)
    })
  }

  const onCloseRequestReceived = (event: IpcMainEvent, requestId: unknown): void => {
    if (event.sender.id !== rendererWebContentsId) {
      return
    }
    if (typeof requestId === 'number' && requestId > lastAcknowledgedRequestId) {
      lastAcknowledgedRequestId = requestId
    }
    // Deliberately do not clear the quit watchdog on acknowledgment. The renderer acks the close
    // request immediately, but confirmation (window:confirm-close) may not follow if a guard
    // hangs or a save dialog is shown. The watchdog must stay armed so a quit that never
    // confirms is bounded and the window is force-destroyed instead of leaving the process alive.
    // The watchdog is cleared on confirmation (onConfirmClose), quit abort (abortQuit), or
    // quit-attempt abort (onQuitAttemptAborted).
  }

  const onConfirmClose = (event: IpcMainEvent): void => {
    if (event.sender.id !== rendererWebContentsId) {
      return
    }
    setWindowCloseInFlight(rendererWebContents, null)
    quitAckWatchdog.clear()
    const confirmAttemptId = pendingQuitAttemptId
    pendingQuitAttemptId = null
    if (!isQuitting() || !quitAttemptCoordinator.isAttemptActive(confirmAttemptId)) {
      // Reset the renderer's shutdown checkpoint latch so the next Quit captures fresh state.
      if (!window.isDestroyed() && !rendererWebContents.isDestroyed()) {
        rendererWebContents.send('window:unload-prevented')
      }
      return
    }
    if (window.isDestroyed()) {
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
    pendingQuitAttemptId = null
    if (isQuitting() && quitAttemptCoordinator.hasActiveAttempt()) {
      abortQuit()
    }
  }

  const onRenderProcessGone = (): void => {
    rendererProcessGone = true
    const close = getWindowCloseInFlight(rendererWebContents)
    if (
      !close?.quitting ||
      !isQuitting() ||
      !quitAttemptCoordinator.isAttemptActive(pendingQuitAttemptId) ||
      window.isDestroyed()
    ) {
      return
    }
    setWindowCloseInFlight(rendererWebContents, null)
    quitAckWatchdog.clear()
    console.warn('[window] Secondary renderer exited during a quit request; destroying window')
    window.destroy()
  }

  const onDidFinishLoad = (): void => {
    rendererProcessGone = false
  }

  const onWillPreventUnload = (): void => {
    setWindowCloseInFlight(rendererWebContents, null)
    quitAckWatchdog.clear()
    quitCloseConfirmed = false
    pendingQuitAttemptId = null
    // Gate global quit thaw on an active cancelable quit so unrelated unloads (installer release, session end) cannot thaw frozen state.
    if (isQuitting() && quitAttemptCoordinator.hasActiveAttempt()) {
      abortQuit()
    }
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
    unregisterQuitParticipant()
    quitAckWatchdog.clear()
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
