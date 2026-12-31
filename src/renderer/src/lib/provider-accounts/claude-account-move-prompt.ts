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
