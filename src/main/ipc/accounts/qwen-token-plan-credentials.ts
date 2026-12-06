import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  clearQwenTokenPlanCookieCredential,
  getQwenTokenPlanCredentialsStatus,
  saveQwenTokenPlanCookieCredential
} from '../../qwen-token-plan/qwen-token-plan-credential-commands'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

export function registerQwenTokenPlanCredentialsHandlers(
  rateLimits: RateLimitService | null,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('qwenTokenPlanCredentials:getStatus', () => getQwenTokenPlanCredentialsStatus())
  ipc.handle('qwenTokenPlanCredentials:saveCookie', (_event, cookie: unknown) =>
    saveQwenTokenPlanCookieCredential(rateLimits, cookie)
  )
  ipc.handle('qwenTokenPlanCredentials:clearCookie', () =>
    clearQwenTokenPlanCookieCredential(rateLimits)
  )
}
