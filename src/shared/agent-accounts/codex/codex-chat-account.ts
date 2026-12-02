import type { CodexRateLimitAccountsState } from '../managed-account-types'

export type CodexChatAccounts = {
  sessionId: string
  accounts: CodexRateLimitAccountsState
  /** Null is the System default row. */
  chatAccountId: string | null
  followsHost: boolean
  systemHistoryBlocked?: string
}

export type CodexChatAccountSelection = {
  sessionId: string
  accountLabel: string
  followsHost: boolean
  alreadySelected?: boolean
  resetsAt?: number
  runningAccountLabel?: string
}
