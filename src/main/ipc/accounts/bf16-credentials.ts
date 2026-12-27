import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  clearBf16ApiKeyCredential,
  getBf16CredentialsStatus,
  saveBf16ApiKeyCredential
} from '../../bf16/bf16-credential-commands'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

export function registerBf16CredentialsHandlers(
  rateLimits: RateLimitService | null,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('bf16Credentials:getStatus', () => getBf16CredentialsStatus())
  ipc.handle('bf16Credentials:saveApiKey', (_event, key: unknown) =>
    saveBf16ApiKeyCredential(rateLimits, key)
  )
  ipc.handle('bf16Credentials:clearApiKey', () => clearBf16ApiKeyCredential(rateLimits))
}
