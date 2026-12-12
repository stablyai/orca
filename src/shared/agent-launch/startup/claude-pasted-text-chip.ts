import { PASTED_TEXT_LINES_PLACEHOLDER } from './agent-prompt-injection'
import { countAgentTuiInputLines } from './agent-tui-input-clear'

/** Whether Claude's composer shows `prompt` as the chip it collapses a long paste into. */
export function isClaudePastedTextChipDraft(draft: string | null, prompt: string): boolean {
  const chip = PASTED_TEXT_LINES_PLACEHOLDER.exec(draft?.trim() ?? '')
  return chip !== null && Number(chip[1] ?? 0) === countAgentTuiInputLines(prompt) - 1
}
