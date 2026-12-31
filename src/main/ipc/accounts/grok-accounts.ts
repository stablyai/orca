import type { IpcHandleRegistrar } from '../lazy-ipc-group'
import { getGrokAccountStatus } from '../../grok-accounts/status'

export function registerGrokAccountHandlers(ipc: IpcHandleRegistrar): void {
  ipc.handle('grokAccounts:getStatus', () => getGrokAccountStatus())
}
