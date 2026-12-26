import {
  CLAUDE_HISTORY_NOT_SHARED_MESSAGE,
  CLAUDE_HISTORY_SHARED_BEFORE_FAILURE_MESSAGE,
  type ClaudeHistoryIsolationResult
} from '#shared/agent-accounts/claude/claude-history-isolation-result'
import {
  countUnsharedClaudeConversations,
  readClaudeHistorySharingStatus
} from '../profiles/setup/claude-profile-history-sharing-status'
import type {
  ClaudeAccountRuntime,
  ClaudeAccountSelection,
  ClaudeAccountStore
} from './claude-account-selection'

/** Saves the account's history choice, then re-runs its folder setup, which links or separates its
 *  history to match. A failed setup, or one that could not share the conversations, restores the previous choice and its links before
 *  rethrowing; conversations that already joined the shared history stay there, and the error says so. */
export async function setClaudeAccountHistoryIsolated(
  deps: {
    store: Pick<ClaudeAccountStore, 'getSettings'>
    selection: ClaudeAccountSelection
    runtimeAuth: Pick<ClaudeAccountRuntime, 'prepareAccountFolder' | 'router'>
  },
  accountId: string,
  isolated: boolean
): Promise<ClaudeHistoryIsolationResult> {
  const account = deps.selection.requireAccount(accountId)
  if (account.managedAuthRuntime === 'wsl') {
    throw new Error('Separate history is available for accounts on this computer only.')
  }
  const wasIsolated = account.historyIsolated === true
  const unsharedConversations = () =>
    countUnsharedClaudeConversations(deps.runtimeAuth.router.accountHome(accountId)).catch(() => 0)
  const unsharedBefore = wasIsolated && !isolated ? await unsharedConversations() : 0
  saveHistoryIsolated(deps, accountId, isolated)
  let partlyShared = false
  try {
    // Strict: a setup that times out before separating must not leave the earlier marker, which lets
    // an unbound launch skip setup while history is still shared; and a setup already running under
    // the previous choice must not stand in for this one.
    const folder = await deps.runtimeAuth.prepareAccountFolder(accountId, { runtime: 'host' }, true)
    if (!isolated) {
      const systemDefault = deps.runtimeAuth.router.systemDefaultHome()
      const status = await readClaudeHistorySharingStatus(folder.readPath, systemDefault)
      if (status === 'not-shared') {
        throw new Error(CLAUDE_HISTORY_NOT_SHARED_MESSAGE)
      }
      partlyShared = status === 'partly-shared'
    }
  } catch (error) {
    if (wasIsolated !== isolated) {
      saveHistoryIsolated(deps, accountId, wasIsolated)
      // Re-links or re-separates whatever the failed setup already changed. Strict, so a rollback
      // that fails too leaves no marker and the next launch sets the account up again.
      await deps.runtimeAuth
        .prepareAccountFolder(accountId, { runtime: 'host' }, true)
        .catch(() => {})
      if ((await unsharedConversations()) < unsharedBefore) {
        throw new Error(CLAUDE_HISTORY_SHARED_BEFORE_FAILURE_MESSAGE, { cause: error })
      }
    }
    throw error
  }
  const state = deps.selection.list()
  return partlyShared ? { ...state, historyPartlyShared: true } : state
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
