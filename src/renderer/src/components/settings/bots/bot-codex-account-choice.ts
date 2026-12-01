import type { CodexManagedAccountSummary } from '../../../../../shared/agent-accounts/managed-account-types'

/** What the Codex account picker can say: a list that failed to load says nothing about the saved
 *  account, so only a successful read may call it removed. Nothing here writes the assignment. */
export type BotCodexAccountChoice =
  | { kind: 'hidden' }
  | { kind: 'unavailable' }
  | { kind: 'ready'; accounts: CodexManagedAccountSummary[]; missing: boolean }

export function botCodexAccountChoice(
  listing: CodexManagedAccountSummary[] | 'failed' | null,
  assignedAccountId: string | undefined
): BotCodexAccountChoice {
  if (listing === null) {
    return { kind: 'hidden' }
  }
  if (listing === 'failed') {
    return { kind: 'unavailable' }
  }
  const accounts = listing.filter((account) => account.managedHomeRuntime !== 'wsl')
  if (accounts.length === 0 && !assignedAccountId) {
    return { kind: 'hidden' }
  }
  const missing = Boolean(assignedAccountId) && !accounts.some(({ id }) => id === assignedAccountId)
  return { kind: 'ready', accounts, missing }
}
