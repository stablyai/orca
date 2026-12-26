import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

export function registerCursorAccountHandlers(
  rateLimits: Pick<RateLimitService, 'getCursorAccountStatus'>,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('cursorAccounts:getStatus', () => rateLimits.getCursorAccountStatus())
}
