import { unsentPromptText } from '../../../../../../shared/text/unsent-prompt-text'

/** The prompt a new agent tab launches with; an unsent draft keeps its trailing space so text typed next starts a new word. */
export function newTabLaunchPromptText(
  prompt: string | undefined,
  promptDelivery: 'auto-submit' | 'draft' | 'submit-after-ready'
): string {
  return promptDelivery === 'draft' ? unsentPromptText(prompt ?? '') : (prompt?.trim() ?? '')
}
