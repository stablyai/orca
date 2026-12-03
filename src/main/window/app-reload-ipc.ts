import { ipcMain } from 'electron'
import { isFullTrustWindowSender } from './app-window-registry'

type OnBeforeRendererReload = (args: { webContentsId: number; ignoreCache: boolean }) => void

let installed = false
let beforeReloadCallback: OnBeforeRendererReload | undefined

/** Process-scoped reload IPC: installed once, survives main-window close, accepts any full window. */
export function registerAppReloadHandler(onBeforeRendererReload?: OnBeforeRendererReload): void {
  beforeReloadCallback = onBeforeRendererReload
  if (installed) {
    return
  }
  installed = true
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

export function resetAppReloadHandlerForTests(): void {
  if (!installed) {
    return
  }
  installed = false
  beforeReloadCallback = undefined
  ipcMain.removeHandler('app:reload')
}
