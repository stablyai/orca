import type * as ClaudeAccountSwitchSessionsModule from './claude-account-switch-sessions'
import { createAccountSwitchPromptStore } from './account-switch-prompt'
import { warnRunningSessionsUnchecked } from './account-switch-unchecked-toast'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'

/** "Move N sessions to <account>?", asked after a person picks a Claude account here. */
export type ClaudeAccountMovePrompt = {
  id: string
  accountLabel: string
  count: number
  liveCount: number
  terminalCount: number
  answer: (move: boolean) => void
}

export const claudeAccountMovePromptStore =
  createAccountSwitchPromptStore<ClaudeAccountMovePrompt>()

type ClaudeAccountSwitchSessions = typeof ClaudeAccountSwitchSessionsModule
type ClaudeSwitchArgs = Parameters<
  ClaudeAccountSwitchSessions['handleRunningClaudeSessionsAfterSwitch']
>[0]

/** Fire-and-forget `handleRunningClaudeSessionsAfterSwitch` that loads the session moves first. */
export function handleRunningClaudeSessionsAfterSwitchLazily(args: ClaudeSwitchArgs): void {
  void loadChunkWithRetry(() => import('./claude-account-switch-sessions'), {
    reloadKey: 'claude-account-switch-sessions',
    // A recovery reload would drop this switch without a word; the toast reports it instead.
    canRecover: () => false
  }).then(
    (sessions) => sessions.handleRunningClaudeSessionsAfterSwitch(args),
    (error: unknown) => {
      console.error('Failed to load the running Claude session handler:', error)
      warnRunningSessionsUnchecked('claude')
    }
  )
}
