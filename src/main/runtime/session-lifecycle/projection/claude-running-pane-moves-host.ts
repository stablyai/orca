import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

export type ClaudeRunningPaneMovesHost = {
  getSettings(): ReturnType<RuntimeStore['getSettings']> | undefined
  getAccounts(): ClaudeRateLimitAccountsState
  tellWindowPaneHeld(ptyId: string, worktreeId: string): void
}
