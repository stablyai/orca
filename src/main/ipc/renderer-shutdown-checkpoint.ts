import { ipcMain } from 'electron'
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
  checkpoints: RendererShutdownCheckpointService
): void {
  // beforeunload cannot await; sync reply confirms staging while navigation paths separately join durability.
  let pendingCheckpoint: Promise<ShutdownCheckpointResult> = Promise.resolve({ ok: true })

  ipcMain.on('app:stage-before-unload-sync', (event, args: RendererShutdownCapture) => {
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
  })

  ipcMain.handle(
    'app:await-before-unload-checkpoint',
    (): Promise<ShutdownCheckpointResult> => pendingCheckpoint
  )
}
