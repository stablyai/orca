import type { CodexAccountService } from '../../codex-accounts/service'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

const CODEX_ACCOUNT_IPC_CHANNELS = [
  'codexAccounts:listStalePanes',
  'codexAccounts:listRecordedPaneLanes',
  'codexAccounts:forgetStalePanes',
  'codexAccounts:list',
  'codexAccounts:add',
  'codexAccounts:cancelPendingLogin',
  'codexAccounts:pendingLoginUrl',
  'codexAccounts:reauthenticate',
  'codexAccounts:remove',
  'codexAccounts:rename',
  'codexAccounts:select'
] as const

export function registerLazyCodexAccountHandlers(
  loadCodexAccounts: () => Promise<CodexAccountService>,
  getSettings?: () => GlobalSettings
): void {
  registerLazyIpcHandleGroup(CODEX_ACCOUNT_IPC_CHANNELS, async (ipc) => {
    const { registerCodexAccountHandlers } = await import('./codex-accounts')
    registerCodexAccountHandlers(await loadCodexAccounts(), getSettings, ipc, {
      registerStartupListeners: false
    })
  })
}
