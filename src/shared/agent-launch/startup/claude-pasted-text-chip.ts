import { countAgentTuiInputLines } from './agent-tui-input-clear'

// Antigravity collapses >=20-line pastes into `[Pasted text #1 +N lines]` and long single-line pastes into `[Pasted text #1 N chars]`.
// Claude (2.1.346) draws it too, N its line breaks (a trailing one counts), without ` +N lines` when there are none.
export const PASTED_TEXT_LINES_PLACEHOLDER = /^\[Pasted text #\d+(?: \+(\d+) lines?)?\]$/

/** Whether Claude's composer shows `prompt` as the chip it collapses a long paste into, after any `leadLine` typed ahead of it. */
export function isClaudePastedTextChipDraft(
  draft: string | null,
  prompt: string,
  leadLine?: string
): boolean {
  // Claude wraps its rows at spaces, also those inside the chip.
  const shown = (draft ?? '').replace(/\s+/g, ' ').trim()
  const lead = leadLine ? `${leadLine} ` : ''
  const chip = shown.startsWith(lead)
    ? PASTED_TEXT_LINES_PLACEHOLDER.exec(shown.slice(lead.length))
    : null
  return chip !== null && Number(chip[1] ?? 0) === countAgentTuiInputLines(prompt) - 1
}
