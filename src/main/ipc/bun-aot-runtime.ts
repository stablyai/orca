import { app, BrowserWindow, ipcMain } from 'electron'
import {
  BUN_AOT_RUNTIME_PROGRESS_CHANNEL,
  type BunAotRuntimeStatus
} from '../../shared/runtime/bun-aot-runtime-contract'
import type { Store } from '../persistence/loading-store/store'
import {
  BunAotRuntimeManager,
  initializeInstalledBunAotRuntime
} from '../runtime/bun-aot-runtime-manager'
import { isTrustedUIRenderer } from './ui'

export function registerBunAotRuntimeHandlers(store: Store): void {
  const userDataPath = app.getPath('userData')
  const appVersion = app.getVersion()
  const manager = new BunAotRuntimeManager(userDataPath, appVersion)

  void initializeInstalledBunAotRuntime({
    enabled: store.getSettings().experimentalBunAotRuntime === true,
    userDataPath,
    appVersion
  })

  manager.subscribe((status: BunAotRuntimeStatus) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(BUN_AOT_RUNTIME_PROGRESS_CHANNEL, status)
      }
    }
  })

  ipcMain.handle('app:bunAotRuntime:getStatus', (event) => {
    if (!isTrustedUIRenderer(event.sender)) {
      throw new Error('Unauthorized renderer')
    }
    return manager.getStatus()
  })

  ipcMain.handle('app:bunAotRuntime:install', (event) => {
    if (!isTrustedUIRenderer(event.sender)) {
      throw new Error('Unauthorized renderer')
    }
    return manager.install()
  })

  ipcMain.handle('app:bunAotRuntime:cancel', (event) => {
    if (!isTrustedUIRenderer(event.sender)) {
      throw new Error('Unauthorized renderer')
    }
    return manager.cancel()
  })

  ipcMain.handle('app:bunAotRuntime:remove', (event) => {
    if (!isTrustedUIRenderer(event.sender)) {
      throw new Error('Unauthorized renderer')
    }
    return manager.remove()
  })
}
