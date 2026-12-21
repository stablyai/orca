import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  clearXiaomiMimoSessionCookieCredential,
  getXiaomiMimoCredentialsStatus,
  saveXiaomiMimoSessionCookieCredential
} from '../../xiaomi-mimo/xiaomi-mimo-credential-commands'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

export function registerXiaomiMimoCredentialsHandlers(
  rateLimits: RateLimitService | null,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('xiaomiMimoCredentials:getStatus', () => getXiaomiMimoCredentialsStatus())
  ipc.handle('xiaomiMimoCredentials:saveCookie', (_event, cookie: unknown) =>
    saveXiaomiMimoSessionCookieCredential(rateLimits, cookie)
  )
  ipc.handle('xiaomiMimoCredentials:clearCookie', () =>
    clearXiaomiMimoSessionCookieCredential(rateLimits)
  )
}
