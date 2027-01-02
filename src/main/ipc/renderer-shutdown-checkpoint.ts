import { ipcMain, type IpcMainEvent } from 'electron'
import { getWindowCloseInFlight } from '../window/renderer-relays/native-unload-coordinator'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import type { WindowWriteAttribution } from '../observability/window-write-attribution'
import { hasFullTrustWindow, windowOfSender } from '../window/app-window-registry'
import type {
  RendererCheckpointStage,
  RendererShutdownCapture,
  RendererShutdownCheckpointService,
  ShutdownCheckpointResult
} from '../core-desktop/renderer-shutdown-checkpoint-service'

export function registerRendererShutdownCheckpointHandler(
  checkpoints: RendererShutdownCheckpointService,
  backendLostDuringQuit?: () => boolean
): () => void {
  // beforeunload cannot await; sync reply confirms staging while navigation paths separately join durability.
  let pendingCheckpoint: Promise<ShutdownCheckpointResult> = Promise.resolve({ ok: true })

  const onStageBeforeUnloadSync = (event: IpcMainEvent, args: RendererShutdownCapture): void => {
    const sender = windowOfSender(event.sender)
    const writer: WindowWriteAttribution | null = sender
      ? sender.trust === 'full'
        ? {
            windowKey: sender.windowKey,
            windowKind: sender.kind,
            webContentsId: sender.webContentsId
          }
        : null
      : hasFullTrustWindow()
        ? null
        : {
            windowKey: MAIN_WINDOW_KEY,
            ...(typeof event?.sender?.id === 'number' ? { webContentsId: event.sender.id } : {})
          }
    let staged: RendererCheckpointStage['staged']
    if (!writer) {
      staged = { ok: false, error: 'Unauthorized shutdown checkpoint sender' }
    } else {
      const result = checkpoints.stage(args, writer.windowKey, writer)
      pendingCheckpoint = result.durable
      staged = result.staged
    }
    event.returnValue = staged
  }

  ipcMain.on('app:stage-before-unload-sync', onStageBeforeUnloadSync)

  ipcMain.handle('app:await-before-unload-checkpoint', (event) => {
    // A closing window cannot retry a dead writer. Keep the failure for the quit report.
    if (!backendLostDuringQuit || !getWindowCloseInFlight(event.sender)?.quitting) {
      return pendingCheckpoint
    }
    return pendingCheckpoint.then((result) =>
      !result.ok && backendLostDuringQuit() ? { ...result, closingAfterBackendLoss: true } : result
    )
  })

  return () => {
    ipcMain.removeListener('app:stage-before-unload-sync', onStageBeforeUnloadSync)
    ipcMain.removeHandler('app:await-before-unload-checkpoint')
  }
}
