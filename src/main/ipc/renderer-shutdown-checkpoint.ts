import { ipcMain } from 'electron'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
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
    const senderWindowKey = sender
      ? sender.trust === 'full'
        ? sender.windowKey
        : null
      : hasFullTrustWindow()
        ? null
        : MAIN_WINDOW_KEY
    let staged: RendererCheckpointStage['staged']
    if (!senderWindowKey) {
      staged = { ok: false, error: 'Unauthorized shutdown checkpoint sender' }
    } else {
      const result = checkpoints.stage(args, senderWindowKey)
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
