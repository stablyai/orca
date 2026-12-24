import { useAppStore } from '@/store/index'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type * as ClaudeAccountSwitchSessionsModule from './claude-account-switch-sessions'
import type { ClaudeAccountSwitchRunningSessions } from '../../../../shared/agent-accounts/claude/claude-account-switch-settings'
import { holdRestartsTypedInSince } from './restart-typing-hold'
import {
  createAccountSwitchPromptStore,
  currentPtyIds,
  pickedSwitchSessions,
  type AccountSwitchPrompt,
  type AccountSwitchPromptAnswer
} from './account-switch-prompt'
import type {
  ClaudeSessionMoveCandidate,
  ClaudeSwitchSessions
} from '../agent-session/accounts/claude/claude-session-account-move'

export type ClaudeAccountSwitchPromptSessions = {
  onAccount: ClaudeSessionMoveCandidate[]
  elsewhere: (ClaudeSessionMoveCandidate & { accountLabel: string })[]
  cantMove: ClaudeSwitchSessions['cantMove']
}

export type ClaudeAccountSwitchPrompt = Omit<AccountSwitchPrompt, 'sessions'> & {
  sessions: ClaudeAccountSwitchPromptSessions
}

export const claudeAccountSwitchPromptStore =
  createAccountSwitchPromptStore<ClaudeAccountSwitchPrompt>()
export const getClaudeAccountSwitchPrompt = claudeAccountSwitchPromptStore.get
export const subscribeClaudeAccountSwitchPrompt = claudeAccountSwitchPromptStore.subscribe

/** `promptsReadAt` marks a restart no one at this window chose, which text typed since then calls off. */
export function queueClaudeRestarts(ptyIds: string[], promptsReadAt?: number): void {
  holdRestartsTypedInSince(ptyIds, promptsReadAt)
  useAppStore.getState().queuePaneAccountRestarts(ptyIds, 'claude')
}

/** Answers the open dialog. "Don't ask again" only turns restarts on, as native chat's resume prompt does. */
export const answerClaudeAccountSwitchPrompt: AccountSwitchPromptAnswer = (
  answer,
  options = {}
) => {
  const request = claudeAccountSwitchPromptStore.get()
  if (!request) {
    return
  }
  claudeAccountSwitchPromptStore.set(null)
  if (answer === 'restart') {
    queueClaudeRestarts(currentPtyIds(pickedSwitchSessions(request.sessions, options.ptyIds)))
  }
  if (options.dontAskAgain) {
    void useAppStore.getState().updateSettings({ claudeAccountSwitchRunningSessions: 'restart' })
  }
}

export function readClaudeRunningSessionsPolicy(
  madeElsewhere?: true
): ClaudeAccountSwitchRunningSessions {
  const policy = useAppStore.getState().settings?.claudeAccountSwitchRunningSessions ?? 'ask'
  // Why: no one at the phone sees a dialog here.
  return policy === 'ask' && madeElsewhere ? 'restart' : policy
}

type ClaudeAccountSwitchSessions = typeof ClaudeAccountSwitchSessionsModule

// Session moves load on the first switch; the prompt store above stays eager for the dialog.
export function loadClaudeAccountSwitchSessions(): Promise<ClaudeAccountSwitchSessions> {
  return loadChunkWithRetry(() => import('./claude-account-switch-sessions'), {
    reloadKey: 'claude-account-switch-sessions'
  })
}

/** Fire-and-forget `handleRunningClaudeSessionsAfterSwitch` that loads the session moves first. */
export function handleRunningClaudeSessionsAfterSwitchLazily(
  args: Parameters<ClaudeAccountSwitchSessions['handleRunningClaudeSessionsAfterSwitch']>[0]
): void {
  void loadClaudeAccountSwitchSessions()
    .then((sessions) => sessions.handleRunningClaudeSessionsAfterSwitch(args))
    .catch((error: unknown) => {
      console.error('Failed to handle running Claude sessions after switch:', error)
    })
}
