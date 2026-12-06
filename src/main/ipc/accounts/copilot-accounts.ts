import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { getCopilotAccountStatus } from '../../rate-limits/providers/copilot/copilot-fetcher'

export function registerCopilotAccountHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('copilotAccounts:getStatus', () => getCopilotAccountStatus())
}
