import { BrowserWindow, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { getCursorAccountStatus } from '../../cursor-accounts/status'
import {
  getCursorAccountPool,
  setCursorAccountPoolPublisher
} from '../../cursor-accounts/cursor-account-pool-host'
import { cancelCursorAgentLogin } from '../../cursor-accounts/cursor-login-process'

function accountId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) {
    throw new Error('Missing Cursor account id.')
  }
  return value
}

function accountIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error('Missing Cursor account order.')
  }
  return value
}

export function registerCursorAccountHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  setCursorAccountPoolPublisher((state) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed() || window.webContents.isDestroyed()) {
        continue
      }
      window.webContents.send('cursorAccounts:changed', state)
    }
  })
  const pool = () => getCursorAccountPool()
  ipc.handle('cursorAccounts:getStatus', () => getCursorAccountStatus())
  ipc.handle('cursorAccounts:list', () => pool().list())
  ipc.handle('cursorAccounts:reorder', (_event, ids: unknown) => pool().reorder(accountIds(ids)))
  ipc.handle('cursorAccounts:logout', (_event, id: unknown) => pool().logout(accountId(id)))
  ipc.handle('cursorAccounts:remove', (_event, id: unknown) => pool().remove(accountId(id)))
  ipc.handle('cursorAccounts:add', () => pool().add())
  // Outside the pool lock: add() waits on the browser without holding that lock.
  ipc.handle('cursorAccounts:cancelAdd', () => {
    cancelCursorAgentLogin()
  })
  ipc.handle('cursorAccounts:refresh', (_event, id: unknown) =>
    pool().refresh(typeof id === 'string' ? accountId(id) : null)
  )
}
