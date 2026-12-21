import { subscribeToIpc } from '../subscribe-to-ipc'
import type { AntigravityAccountSelectionChange } from '../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { AntigravityAccountsApi } from './agent-account-api'

export const antigravityAccountsApi = {
  onSelectedElsewhere: (callback: (change: AntigravityAccountSelectionChange) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      change: AntigravityAccountSelectionChange
    ) => callback(change)
    return subscribeToIpc('antigravityAccounts:selectedElsewhere', listener)
  }
} satisfies AntigravityAccountsApi
