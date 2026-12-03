import { ipcMain, type BrowserWindow } from 'electron'
import {
  hasFullTrustWindow,
  isFullTrustWindowSender,
  onAppWindowsChanged
} from './app-window-registry'

let appReloadHandlerTokenCounter = 0
let activeAppReloadHandlerToken: number | null = null
let activeAppReloadUnsubscribe: (() => void) | null = null

export function registerAppReloadHandler(
  mainWindow: BrowserWindow,
  onBeforeRendererReload?: (args: { webContentsId: number; ignoreCache: boolean }) => void
): void {
  // Process-global IPC outlives windows; guard both window and WebContents lifetimes.
  activeAppReloadUnsubscribe?.()
  activeAppReloadUnsubscribe = null
  const handlerToken = ++appReloadHandlerTokenCounter
  activeAppReloadHandlerToken = handlerToken
  const mainWebContents = mainWindow.webContents
  ipcMain.removeHandler('app:reload')
  ipcMain.handle('app:reload', async (event) => {
    const isMainFallback =
      !mainWindow.isDestroyed() &&
      !mainWebContents.isDestroyed() &&
      event.sender === mainWebContents
    if (!isFullTrustWindowSender(event.sender) && !isMainFallback) {
      return
    }
    const { reloadWithRendererCheckpoint } =
      await import('./renderer-relays/native-unload-coordinator')
    return reloadWithRendererCheckpoint(event.sender, false, onBeforeRendererReload)
  })
  const cleanupIfNoFullWindows = (): void => {
    if (activeAppReloadHandlerToken !== handlerToken) {
      unsubscribeWindowChange()
      return
    }
    if (hasFullTrustWindow()) {
      return
    }
    // Remove the process-global handler so windowless macOS does not retain a closed window.
    ipcMain.removeHandler('app:reload')
    activeAppReloadHandlerToken = null
    activeAppReloadUnsubscribe = null
    unsubscribeWindowChange()
  }
  const unsubscribeWindowChange = onAppWindowsChanged((change) => {
    if (change.type === 'unregistered') {
      cleanupIfNoFullWindows()
    }
  })
  activeAppReloadUnsubscribe = unsubscribeWindowChange
  mainWindow.on('closed', cleanupIfNoFullWindows)
}
