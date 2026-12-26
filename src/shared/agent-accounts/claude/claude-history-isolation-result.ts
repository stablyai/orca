import type { ClaudeRateLimitAccountsState } from '../managed-account-types'

export const CLAUDE_HISTORY_NOT_SHARED_MESSAGE =
  "This account's conversations could not be shared, so it keeps its separate history. This happens when its folder and System default's are on different drives, or when a file is in use."

export const CLAUDE_HISTORY_SHARED_BEFORE_FAILURE_MESSAGE =
  "Sharing didn't finish, so this account is back on separate history. Some of its conversations had already joined your shared history and stay there. Try again to share the rest."

export type ClaudeHistoryIsolationResult = ClaudeRateLimitAccountsState & {
  /** Sharing worked, but some conversation files could not move and stay in the account's folder. */
  historyPartlyShared?: true
}
