import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  getZcodePlanCredentialsStatus,
  removeZcodePlanCredential,
  saveZcodePlanCredential,
  selectZcodePlanCredential
} from '../../zcode/zcode-plan-credential-commands'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

export function registerZcodePlanCredentialsHandlers(
  rateLimits: RateLimitService | null,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('zcodePlanCredentials:getStatus', () => getZcodePlanCredentialsStatus())
  ipc.handle('zcodePlanCredentials:saveApiKey', (_event, key: unknown) =>
    saveZcodePlanCredential(rateLimits, { apiKey: key }, 'primary')
  )
  ipc.handle('zcodePlanCredentials:clearApiKey', () =>
    removeZcodePlanCredential(rateLimits, undefined, 'primary')
  )
  ipc.handle('zcodePlanCredentials:savePlan', (_event, plan: unknown) =>
    saveZcodePlanCredential(rateLimits, plan)
  )
  ipc.handle('zcodePlanCredentials:removePlan', (_event, id: unknown) =>
    removeZcodePlanCredential(rateLimits, id)
  )
  ipc.handle('zcodePlanCredentials:selectPlan', (_event, id: unknown) =>
    selectZcodePlanCredential(rateLimits, id)
  )
}
