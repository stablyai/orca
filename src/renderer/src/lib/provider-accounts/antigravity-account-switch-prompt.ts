import { useAppStore } from '@/store/index'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type * as AntigravityAccountSwitchSessionsModule from './antigravity-account-switch-sessions'
import type { ClaudeAccountSwitchRunningSessions } from '../../../../shared/agent-accounts/claude/claude-account-switch-settings'
import {
  createAccountSwitchPromptStore,
  currentPtyIds,
  pickedSwitchSessions,
  type AccountSwitchPrompt,
  type AccountSwitchPromptAnswer
} from './account-switch-prompt'

export const antigravityAccountSwitchPromptStore =
  createAccountSwitchPromptStore<AccountSwitchPrompt>()
export const getAntigravityAccountSwitchPrompt = antigravityAccountSwitchPromptStore.get
export const subscribeAntigravityAccountSwitchPrompt = antigravityAccountSwitchPromptStore.subscribe

/** Answers the open dialog. "Don't ask again" only turns restarts on, as Claude's does. */
export const answerAntigravityAccountSwitchPrompt: AccountSwitchPromptAnswer = (
  answer,
  options = {}
) => {
  const request = antigravityAccountSwitchPromptStore.get()
  if (!request) {
    return
  }
  antigravityAccountSwitchPromptStore.set(null)
  if (answer === 'restart') {
    useAppStore
      .getState()
      .queuePaneAccountRestarts(
        currentPtyIds(pickedSwitchSessions(request.sessions, options.ptyIds)),
        'antigravity'
      )
  }
  if (options.dontAskAgain) {
    void useAppStore
      .getState()
      .updateSettings({ antigravityAccountSwitchRunningSessions: 'restart' })
  }
}

export function readAntigravityRunningSessionsPolicy(
  madeElsewhere?: true
): ClaudeAccountSwitchRunningSessions {
  const policy = useAppStore.getState().settings?.antigravityAccountSwitchRunningSessions ?? 'ask'
  // Why: no one at the CLI or another client sees a dialog here.
  return policy === 'ask' && madeElsewhere ? 'restart' : policy
}

// Terminal restarts load on the first switch; the prompt store above stays eager for the dialog.
export function loadAntigravityAccountSwitchSessions(): Promise<
  typeof AntigravityAccountSwitchSessionsModule
> {
  return loadChunkWithRetry(() => import('./antigravity-account-switch-sessions'), {
    reloadKey: 'antigravity-account-switch-sessions'
  })
}
