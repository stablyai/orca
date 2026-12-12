import { BrowserWindow, ipcMain } from 'electron'
import {
  BUN_AOT_RUNTIME_PROGRESS_CHANNEL,
  type BunAotRuntimeStatus
} from '../../shared/runtime/bun-aot-runtime-contract'
import type { Store } from '../persistence/loading-store/store'
import { startBunAotRuntime } from '../startup/bun-aot-runtime-boot'
import { isTrustedUIRenderer } from './ui'

export function registerBunAotRuntimeHandlers(store: Store): void {
  const { manager } = startBunAotRuntime(store)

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
