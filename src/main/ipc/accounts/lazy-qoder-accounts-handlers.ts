import type { QoderAccountService } from '../../qoder-accounts/service'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

const QODER_ACCOUNT_IPC_CHANNELS = [
  'qoderAccounts:list',
  'qoderAccounts:add',
  'qoderAccounts:cancelPendingLogin',
  'qoderAccounts:pendingLoginUrl',
  'qoderAccounts:reauthenticate',
  'qoderAccounts:remove',
  'qoderAccounts:rename',
  'qoderAccounts:select'
] as const

export function registerLazyQoderAccountHandlers(qoderAccounts: QoderAccountService): void {
  registerLazyIpcHandleGroup(QODER_ACCOUNT_IPC_CHANNELS, async (ipc) => {
    const { registerQoderAccountHandlers } = await import('./qoder-accounts')
    registerQoderAccountHandlers(qoderAccounts, ipc)
  })
}
