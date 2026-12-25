import type { ClaudeRateLimitAccountsState } from '../../../shared/agent-accounts/managed-account-types'
import type {
  ClaudeAccountRuntime,
  ClaudeAccountSelection,
  ClaudeAccountStore
} from './claude-account-selection'

/** Saves the account's history choice, then re-runs its folder setup, which links or separates its
 *  history to match. A failed setup restores the previous choice and its links before rethrowing. */
export async function setClaudeAccountHistoryIsolated(
  deps: {
    store: Pick<ClaudeAccountStore, 'getSettings'>
    selection: ClaudeAccountSelection
    runtimeAuth: Pick<ClaudeAccountRuntime, 'prepareAccountFolder'>
  },
  accountId: string,
  isolated: boolean
): Promise<ClaudeRateLimitAccountsState> {
  const account = deps.selection.requireAccount(accountId)
  if (account.managedAuthRuntime === 'wsl') {
    throw new Error('Separate history is available for accounts on this computer only.')
  }
  const wasIsolated = account.historyIsolated === true
  saveHistoryIsolated(deps, accountId, isolated)
  try {
    // Strict when separating: a setup that times out before separating must not leave the earlier
    // marker, which lets an unbound launch skip setup while history is still shared.
    await deps.runtimeAuth.prepareAccountFolder(accountId, { runtime: 'host' }, isolated)
  } catch (error) {
    if (wasIsolated !== isolated) {
      saveHistoryIsolated(deps, accountId, wasIsolated)
      // Re-links or re-separates whatever the failed setup already changed. Strict, so a rollback
      // that fails too leaves no marker and the next launch sets the account up again.
      await deps.runtimeAuth
        .prepareAccountFolder(accountId, { runtime: 'host' }, true)
        .catch(() => {})
    }
    throw error
  }
  return deps.selection.list()
}

function saveHistoryIsolated(
  deps: { store: Pick<ClaudeAccountStore, 'getSettings'>; selection: ClaudeAccountSelection },
  accountId: string,
  isolated: boolean
): void {
  const accounts = deps.store.getSettings().claudeManagedAccounts.map((account) => {
    const { historyIsolated: _previous, ...rest } = account
    return account.id !== accountId
      ? account
      : isolated
        ? { ...rest, historyIsolated: true as const }
        : rest
  })
  deps.selection.saveSettings({ claudeManagedAccounts: accounts })
}
