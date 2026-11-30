import { ipcMain, type WebContents } from 'electron'
import type {
  RendererShutdownCapture,
  RendererShutdownCheckpointService,
  ShutdownCheckpointResult
} from '../core-desktop/renderer-shutdown-checkpoint-service'

export function registerRendererShutdownCheckpointHandler(
  checkpoints: RendererShutdownCheckpointService
): void {
  // beforeunload cannot await; sync reply confirms staging while navigation paths separately join durability.
  const pendingCheckpoints = new WeakMap<WebContents, Promise<ShutdownCheckpointResult>>()

  ipcMain.on('app:stage-before-unload-sync', (event, args: RendererShutdownCapture) => {
    const result = checkpoints.stage(args)
    pendingCheckpoints.set(event.sender, result.durable)
    event.returnValue = result.staged
  })

  ipcMain.handle(
    'app:await-before-unload-checkpoint',
    (event): Promise<ShutdownCheckpointResult> =>
      pendingCheckpoints.get(event.sender) ?? Promise.resolve({ ok: true })
  )
}
