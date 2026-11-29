import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  clearCommandCodeApiKeyCredential,
  getCommandCodeCredentialsStatus,
  saveCommandCodeApiKeyCredential
} from '../../command-code/command-code-credential-commands'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

export function registerCommandCodeCredentialsHandlers(
  rateLimits: RateLimitService | null,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('commandCodeCredentials:getStatus', () => getCommandCodeCredentialsStatus())
  ipc.handle('commandCodeCredentials:saveApiKey', (_event, key: unknown) =>
    saveCommandCodeApiKeyCredential(rateLimits, key)
  )
  ipc.handle('commandCodeCredentials:clearApiKey', () =>
    clearCommandCodeApiKeyCredential(rateLimits)
  )
}
