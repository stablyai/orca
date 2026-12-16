import { useAppStore } from '@/store/index'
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
