import type { ClaudeRateLimitAccountsState } from '#shared/agent-accounts/managed-account-types'

/** Opens the folder picker at the folder in use and saves the pick; null accountId is System default. */
export async function pickClaudeConfigFolder(
  accountId: string | null,
  current: string | undefined,
  unchanged: ClaudeRateLimitAccountsState
): Promise<ClaudeRateLimitAccountsState> {
  // Config folders such as ~/.claude-personal are hidden on macOS and Linux.
  const dir = await window.api.shell.pickDirectory({ defaultPath: current, showHiddenFiles: true })
  return dir ? window.api.claudeAccounts.setConfigDir({ accountId, dir }) : unchanged
}
