import { COMPOSER_TOP_FRAME_PREFIX } from '#shared/terminal/input/terminal-composer-draft'
import type { RuledScreen } from './screen-input-veto'
import { claudeStartupMenuFooterRows } from './startup-dialog-blocked-signals'

// Every Claude menu, picker and text entry ends with what its Esc key does. A turn's "esc to interrupt" is no menu.
const CLAUDE_MENU_KEY_ROW_RE = /\besc to (?:go back|back|cancel|clear|close|exit|skip)\b/i
// The top rule of a full-screen menu, for a pane so small that the key row is cut off.
const CLAUDE_MENU_TOP_RE = /^\u2594{8,}/
// The transcript, after a running turn's "working · ", its key list, and the wait for an external editor.
// A narrow pane cuts the first one short.
const CLAUDE_COVERED_INPUT_RE =
  /^\s*(?:(?:[a-z ]+ \u00B7 )?Showing detailed tran|q\/\S+ to exit\b|Save and close the editor\b)/
// Normal mode searches earlier prompts under an input box that looks live.
const CLAUDE_PROMPT_SEARCH_RE = /^\s*(?:search prompts|no matching prompt):/
const CLAUDE_INPUT_ROW_RE = /^(?:\u276F|!\u00A0)/

function showsInputBox(lines: readonly string[]): boolean {
  return lines.some(
    (line, index) =>
      CLAUDE_INPUT_ROW_RE.test(line) && COMPOSER_TOP_FRAME_PREFIX.test(lines[index - 1] ?? '')
  )
}

/** Whether Claude shows a menu, its transcript or a prompt search, which typed text and Enter would reach
 *  in place of its input box; false when the screen does not say. */
export function showsOpenClaudeMenu(screen: Pick<RuledScreen, 'lines'> | null): boolean {
  const lines = screen?.lines ?? []
  const painted = lines.filter((line) => line.trim() !== '')
  if (CLAUDE_PROMPT_SEARCH_RE.test(painted.at(-1) ?? '')) {
    return true
  }
  // The last rows as one: a narrow pane wraps the key row.
  const tail = painted.slice(-3)
  return (
    (CLAUDE_MENU_KEY_ROW_RE.test(tail.join(' ').replace(/\s+/g, ' ')) ||
      claudeStartupMenuFooterRows(painted) > 0 ||
      tail.some((line) => CLAUDE_COVERED_INPUT_RE.test(line)) ||
      painted.some((line) => CLAUDE_MENU_TOP_RE.test(line))) &&
    !showsInputBox(lines)
  )
}
