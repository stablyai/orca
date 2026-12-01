import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { CopilotAccountStatus } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { readCopilotCliAccount } from '../../rate-limits/providers/copilot/copilot-cli-user-cache'

export function registerCopilotAccountHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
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
