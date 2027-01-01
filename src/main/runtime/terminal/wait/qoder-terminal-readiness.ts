import {
  COMPOSER_FRAME_LINE,
  COMPOSER_TOP_FRAME_PREFIX,
  type TerminalCursorContext
} from '#shared/terminal/input/terminal-composer-draft'
import { QODER_EMPTY_BUFFER_HINT } from '#shared/agent-launch/startup/readiness/qoder-composer-ready'

/** Rows read around the cursor; a wrapped prompt suggestion pushes the bottom rule down. */
const COMPOSER_CURSOR_ROWS = 6
// Why the cursor: after a turn the prompt suggestion replaces the placeholder (#53789), and as plain
// text it reads like a draft. Qoder parks its cursor right after `>` (`*` in YOLO) while the focused
// composer is empty, and a pending approval unfocuses it; a draft's caret at its start rests there too.
const EMPTY_PROMPT_BEFORE_CURSOR_RE = /^\s*[>*]\s*$/
// Why the hint: Qoder's status row shows it only while the buffer is empty. Colors can't tell the
// suggestion from a draft: most themes paint both in custom hex colors. The status row right-aligns it
// with nothing before it once idle, so transcript prose ending in it isn't a match.
const EMPTY_BUFFER_HINT_RE = new RegExp(`^\\s+${QODER_EMPTY_BUFFER_HINT}\\s*$`)
const CHINESE_PLACEHOLDER_LINE_RE =
  /^\s*(?:[>*]\s*)?\u8f93\u5165\u6d88\u606f\u6216 @path\/to\/file\s*$/i
const CHINESE_TRUST_EXIT_LINE_RE =
  /^\s*(?:[>\u276f*]\s*)?2\.\s*\u4e0d\u4fe1\u4efb\u5e76\u9000\u51fa\s*$/
const ACTIVE_PROMPT_DRAFT_LINE_RE = /^\s*[>*]\s+\S/

// The status row sits on the composer's top frame, or on the rule above the mode banner (up to three rows
// in a narrow terminal). Any rule higher up belongs to the transcript.
function statusRowShowsEmptyBufferHint(rows: readonly string[]): boolean {
  const topFrame = rows.length - 2
  const bannerRule = rows.slice(0, topFrame).findLastIndex((row) => COMPOSER_FRAME_LINE.test(row))
  return [topFrame, bannerRule].some((rule) =>
    EMPTY_BUFFER_HINT_RE.test((rows[rule - 1] ?? '').toLowerCase())
  )
}

function cursorRestsInEmptyFramedComposer(cursor: TerminalCursorContext | null): boolean {
  return (
    cursor !== null &&
    EMPTY_PROMPT_BEFORE_CURSOR_RE.test(cursor.beforeCursor) &&
    statusRowShowsEmptyBufferHint(cursor.rows) &&
    COMPOSER_TOP_FRAME_PREFIX.test(cursor.rows.at(-2) ?? '') &&
    cursor.rowsBelow.some((row) => COMPOSER_FRAME_LINE.test(row))
  )
}

export function showsActiveChineseQoderPlaceholder(nonBlankLines: readonly string[]): boolean {
  const tailStart = Math.max(0, nonBlankLines.length - 6)
  for (let i = nonBlankLines.length - 1; i >= tailStart; i -= 1) {
    if (!CHINESE_PLACEHOLDER_LINE_RE.test(nonBlankLines[i])) {
      continue
    }
    const below = nonBlankLines.slice(i + 1)
    const rulesBelow = below.filter((row) => COMPOSER_FRAME_LINE.test(row)).length
    return rulesBelow <= 1 && !below.some((row) => ACTIVE_PROMPT_DRAFT_LINE_RE.test(row))
  }
  return false
}

function showsActiveChineseTrustDialog(nonBlankLines: readonly string[]): boolean {
  const tailStart = Math.max(0, nonBlankLines.length - 4)
  for (let i = nonBlankLines.length - 1; i >= tailStart; i -= 1) {
    if (!CHINESE_TRUST_EXIT_LINE_RE.test(nonBlankLines[i])) {
      continue
    }
    const below = nonBlankLines.slice(i + 1)
    return (
      !below.some((row) => COMPOSER_FRAME_LINE.test(row)) &&
      !showsActiveChineseQoderPlaceholder(below)
    )
  }
  return false
}

// Captured Qoder 1.1.64 paints its idle OSC title even while the trust menu owns input.
export function isQoderComposerReady(
  screenLines: readonly string[] | null,
  readCursor: (rowsAroundCursor: number) => TerminalCursorContext | null = () => null
): boolean {
  if (!screenLines) {
    return false
  }
  const screen = screenLines.join('\n').toLowerCase()
  const nonBlankLines = screenLines.filter((line) => line.trim().length > 0)
  return (
    // Why the placeholder too: screen-reader mode draws the composer without rules.
    (screen.includes('type your message or @path/to/file') ||
      showsActiveChineseQoderPlaceholder(nonBlankLines) ||
      cursorRestsInEmptyFramedComposer(readCursor(COMPOSER_CURSOR_ROWS))) &&
    !screen.includes("don't trust and exit") &&
    !showsActiveChineseTrustDialog(nonBlankLines)
  )
}
