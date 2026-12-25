import { withManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import type { ClaudeAccountSettings } from './claude-account-selection'

/** The settings patch that drops a removed account and the name the user gave it. */
export function settingsWithoutClaudeAccount(
  settings: ClaudeAccountSettings,
  accountId: string
): Partial<ClaudeAccountSettings> {
  const names = withManagedAccountDisplayName(
    settings.managedAccountDisplayNames,
    'claude',
    accountId,
    null
  )
  return {
    claudeManagedAccounts: settings.claudeManagedAccounts.filter((entry) => entry.id !== accountId),
    ...(names ? { managedAccountDisplayNames: names } : {})
  }
}
