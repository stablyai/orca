import type { ClaudeRateLimitAccountsState } from '../../../shared/agent-accounts/managed-account-types'
import type {
  ClaudeAccountRuntime,
  ClaudeAccountSelection,
  ClaudeAccountStore
} from './claude-account-selection'

/** Saves the account's history choice, then re-runs its folder setup, which links or separates its
 *  history to match. */
export async function setClaudeAccountHistoryIsolated(
  deps: {
    store: Pick<ClaudeAccountStore, 'getSettings'>
    selection: ClaudeAccountSelection
    runtimeAuth: Pick<ClaudeAccountRuntime, 'prepareAccountFolder'>
  },
  accountId: string,
  isolated: boolean
): Promise<ClaudeRateLimitAccountsState> {
  if (deps.selection.requireAccount(accountId).managedAuthRuntime === 'wsl') {
    throw new Error('Separate history is available for accounts on this computer only.')
  }
  const accounts = deps.store.getSettings().claudeManagedAccounts.map((account) => {
    const { historyIsolated: _previous, ...rest } = account
    return account.id !== accountId
      ? account
      : isolated
        ? { ...rest, historyIsolated: true as const }
        : rest
  })
  deps.selection.saveSettings({ claudeManagedAccounts: accounts })
  await deps.runtimeAuth.prepareAccountFolder(accountId, { runtime: 'host' })
  return deps.selection.list()
}
