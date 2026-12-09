import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  clearDeepSeekApiKeyCredential,
  getDeepSeekCredentialsStatus,
  saveDeepSeekApiKeyCredential
} from '../../deepseek/deepseek-credential-commands'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

export function registerDeepSeekCredentialsHandlers(
  rateLimits: RateLimitService | null,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('deepseekCredentials:getStatus', () => getDeepSeekCredentialsStatus())
  ipc.handle('deepseekCredentials:saveApiKey', (_event, key: unknown) =>
    saveDeepSeekApiKeyCredential(rateLimits, key)
  )
  ipc.handle('deepseekCredentials:clearApiKey', () => clearDeepSeekApiKeyCredential(rateLimits))
}
