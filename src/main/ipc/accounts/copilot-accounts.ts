import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { CopilotAccountStatus } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { retainCopilotSettingsSurface } from '../../providers/accounts/provider-usage-policy'
import { readCopilotCliAccount } from '../../rate-limits/providers/copilot/copilot-cli-user-cache'

const settingsSurfaces = new Map<number, () => void>()
let nextSettingsSurfaceId = 1

export function registerCopilotAccountHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('copilotAccounts:openSettingsSurface', () => {
    const id = nextSettingsSurfaceId
    nextSettingsSurfaceId += 1
    settingsSurfaces.set(id, retainCopilotSettingsSurface())
    return id
  })
  ipc.handle('copilotAccounts:closeSettingsSurface', (_event, id: unknown) => {
    if (typeof id !== 'number') {
      return
    }
    const release = settingsSurfaces.get(id)
    settingsSurfaces.delete(id)
    release?.()
  })
  ipc.handle('copilotAccounts:getStatus', async (): Promise<CopilotAccountStatus> => {
    try {
      return { ...(await readCopilotCliAccount()), error: null }
    } catch (error) {
      return {
        signedIn: false,
        login: null,
        planType: null,
        error: error instanceof Error ? error.message : 'Unable to read Copilot sign-in'
      }
    }
  })
}
