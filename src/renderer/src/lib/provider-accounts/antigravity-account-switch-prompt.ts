import { useAppStore } from '@/store/index'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type * as AntigravityAccountSwitchSessionsModule from './antigravity-account-switch-sessions'
import type { AntigravityAccountSelectResult } from '../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { warnRunningSessionsUnchecked } from './account-switch-unchecked-toast'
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
    reloadKey: 'antigravity-account-switch-sessions',
    // A recovery reload would drop this switch without a word; the caller reports it instead.
    canRecover: () => false
  })
}

/** For a switch whose running terminals could not be looked at, unless the user keeps them anyway. */
export function warnRunningAntigravityTerminalsUnchecked(
  switched: Pick<AntigravityAccountSelectResult, 'runningTerminals' | 'runningSessions'>,
  madeElsewhere?: true
): void {
  const { runningTerminals, runningSessions } = switched
  const left = runningTerminals
    ? !runningTerminals.keepRunning && runningTerminals.terminals.length > 0
    : Boolean(runningSessions?.canRestart || runningSessions?.notMoved)
  if (left && readAntigravityRunningSessionsPolicy(madeElsewhere) !== 'keep') {
    warnRunningSessionsUnchecked('antigravity')
  }
}
