import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  clearOpenRouterApiKeyCredential,
  getOpenRouterCredentialsStatus,
  saveOpenRouterApiKeyCredential
} from '../../openrouter/openrouter-credential-commands'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

export function registerOpenRouterCredentialsHandlers(
  rateLimits: RateLimitService | null,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('openrouterCredentials:getStatus', () => getOpenRouterCredentialsStatus())
  ipc.handle('openrouterCredentials:saveApiKey', (_event, key: unknown) =>
    saveOpenRouterApiKeyCredential(rateLimits, key)
  )
  ipc.handle('openrouterCredentials:clearApiKey', () => clearOpenRouterApiKeyCredential(rateLimits))
}
