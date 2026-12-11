import { ipcMain, type BrowserWindow } from 'electron'

let appReloadHandlerTokenCounter = 0
let activeAppReloadHandlerToken: number | null = null

export function registerAppReloadHandler(
  mainWindow: BrowserWindow,
  onBeforeRendererReload?: (args: { webContentsId: number; ignoreCache: boolean }) => void
): void {
  // Process-global IPC outlives windows; guard both window and WebContents lifetimes.
  const handlerToken = ++appReloadHandlerTokenCounter
  activeAppReloadHandlerToken = handlerToken
  const mainWebContents = mainWindow.webContents
  ipcMain.removeHandler('app:reload')
  ipcMain.handle('app:reload', async (event) => {
    if (
      mainWindow.isDestroyed() ||
      mainWebContents.isDestroyed() ||
      event.sender !== mainWebContents
    ) {
      return
    }
    const { reloadWithRendererCheckpoint } =
      await import('./renderer-relays/native-unload-coordinator')
    return reloadWithRendererCheckpoint(mainWebContents, false, onBeforeRendererReload)
  })
  mainWindow.on('closed', () => {
    if (activeAppReloadHandlerToken !== handlerToken) {
      return
    }
    // Remove the process-global handler so windowless macOS does not retain a closed window.
    ipcMain.removeHandler('app:reload')
    activeAppReloadHandlerToken = null
  })
}
