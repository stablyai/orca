import { COMPOSER_TOP_FRAME_PREFIX } from '#shared/terminal/input/terminal-composer-draft'
import { findClaudeInputRow } from './claude-open-menu'

// Claude Code 2.1.354 shows this right above the input box. Its docs say the footer.
const CLAUDE_DICTATION_RE =
  /(?:^|\s{2})(?:\u25CF REC\b|(?:keep holding|listening|Transcribing)\u2026\s*$)/

/** Whether Claude records or transcribes a voice. Typed text ends the recording, and its box can be empty. */
export function showsClaudeDictation(lines: readonly string[]): boolean {
  const input = findClaudeInputRow(lines)
  if (input === -1) {
    return false
  }
  const bottomRule = lines.findIndex(
    (line, index) => index > input && COMPOSER_TOP_FRAME_PREFIX.test(line)
  )
  const footer = bottomRule === -1 ? [] : lines.slice(bottomRule + 1)
  return [lines[input - 2] ?? '', ...footer].some((line) => CLAUDE_DICTATION_RE.test(line))
}
