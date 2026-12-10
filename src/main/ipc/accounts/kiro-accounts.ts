import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { readKiroAccountStatus } from '../../rate-limits/providers/kiro/kiro-auth'

export function registerKiroAccountHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('kiroAccounts:getStatus', () => readKiroAccountStatus())
}
