import type { IpcHandleRegistrar } from '../lazy-ipc-group'
import { getCopilotAccountStatus } from '../../rate-limits/providers/copilot/copilot-account-status'

export function registerCopilotAccountHandlers(ipc: IpcHandleRegistrar): void {
  ipc.handle('copilotAccounts:getStatus', () => getCopilotAccountStatus())
}
