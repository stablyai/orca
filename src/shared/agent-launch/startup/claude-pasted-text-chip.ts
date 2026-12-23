import { countAgentTuiInputLines } from './agent-tui-input-clear'

// Antigravity collapses >=20-line pastes into `[Pasted text #1 +N lines]` and long single-line pastes into `[Pasted text #1 N chars]`.
// Claude (2.1.346) draws it too, N its line breaks (a trailing one counts), without ` +N lines` when there are none.
export const PASTED_TEXT_LINES_PLACEHOLDER = /^\[Pasted text #\d+(?: \+(\d+) lines?)?\]$/

/** Whether Claude's composer shows `prompt` as the chip it collapses a long paste into. */
export function isClaudePastedTextChipDraft(draft: string | null, prompt: string): boolean {
  const chip = PASTED_TEXT_LINES_PLACEHOLDER.exec(draft?.trim() ?? '')
  return chip !== null && Number(chip[1] ?? 0) === countAgentTuiInputLines(prompt) - 1
}
