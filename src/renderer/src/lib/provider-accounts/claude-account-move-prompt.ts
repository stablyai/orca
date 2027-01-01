import type * as ClaudeAccountSessionMovesModule from './claude-account-session-moves'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { warnRunningSessionsUnchecked } from './account-switch-unchecked-toast'
import { createAccountSwitchPromptStore } from './account-switch-prompt'

/** "Move N sessions to <account>?", asked after a person picks a Claude account here. */
export type ClaudeAccountMovePrompt = {
  id: string
  accountLabel: string
  count: number
  /** Those at work, which moving interrupts. */
  workingCount: number
  terminalCount: number
  answer: (move: boolean) => void
}

export const claudeAccountMovePromptStore =
  createAccountSwitchPromptStore<ClaudeAccountMovePrompt>()

type Pick = Parameters<(typeof ClaudeAccountSessionMovesModule)['askAboutClaudeSessions']>[0]

/** Fire-and-forget `askAboutClaudeSessions` that loads the session moves first. */
export function askAboutClaudeSessionsLazily(args: Pick): void {
  void loadChunkWithRetry(() => import('./claude-account-session-moves'), {
    reloadKey: 'claude-account-session-moves',
    // A recovery reload would drop this switch without a word; the toast reports it instead.
    canRecover: () => false
  }).then(
    (moves) => moves.askAboutClaudeSessions(args),
    (error: unknown) => {
      console.error('Failed to load the running Claude session handler:', error)
      warnRunningSessionsUnchecked('claude')
    }
  )
}
