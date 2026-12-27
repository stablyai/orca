import { ipcMain } from 'electron'
import { isFullTrustWindowSender } from './app-window-registry'

type OnBeforeRendererReload = (args: { webContentsId: number; ignoreCache: boolean }) => void

let beforeReloadCallback: OnBeforeRendererReload | undefined

/** Process-scoped reload IPC: idempotent across main re-creates, survives window close, accepts any full window. */
export function registerAppReloadHandler(onBeforeRendererReload?: OnBeforeRendererReload): void {
  beforeReloadCallback = onBeforeRendererReload
  ipcMain.removeHandler('app:reload')
  ipcMain.handle('app:reload', async (event) => {
    if (!isFullTrustWindowSender(event.sender)) {
      return
    }
    const { reloadWithRendererCheckpoint } =
      await import('./renderer-relays/native-unload-coordinator')
    return reloadWithRendererCheckpoint(event.sender, false, beforeReloadCallback)
  })
}
