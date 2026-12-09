import {
  COMPOSER_FRAME_LINE,
  COMPOSER_TOP_FRAME_PREFIX,
  type TerminalCursorContext
} from '../../../../shared/terminal/input/terminal-composer-draft'

/** Rows read around the cursor; a wrapped prompt suggestion pushes the bottom rule down. */
const COMPOSER_CURSOR_ROWS = 6
// Why the cursor: after a turn the prompt suggestion replaces the placeholder (#53789), and as plain
// text it reads like a draft. Qoder parks its cursor right after `>` (`*` in YOLO) while the focused
// composer is empty, and a pending approval unfocuses it; a draft's caret at its start rests there too.
const EMPTY_PROMPT_BEFORE_CURSOR_RE = /^\s*[>*]\s*$/
// Why the hint: Qoder's status row shows it only while the buffer is empty. Colors can't tell the
// suggestion from a draft: most themes paint both in custom hex colors. Only the right-aligned
// status row counts: the row above the rule that tops the mode banner (or above the composer's top
// frame when there is no banner), so transcript text quoting the hint above a rule of its own can't
// pass a caret-at-start draft as empty.
const EMPTY_BUFFER_HINT_RE =
  /^\s+(?:\? for shortcuts|press tab twice for more|\u6309 \? \u67e5\u770b\u5feb\u6377\u952e|\u8fde\u7eed\u6309\u4e24\u6b21 tab \u67e5\u770b\u66f4\u591a)\s*$/

function isEmptyBufferHintRow(row: string | undefined): boolean {
  return EMPTY_BUFFER_HINT_RE.test((row ?? '').toLowerCase())
}

function isBannerText(row: string): boolean {
  return row.trim() !== '' && !COMPOSER_FRAME_LINE.test(row)
}

/** `rows` end at the cursor row, with the composer's top frame right above it. */
function hasPinnedEmptyBufferHint(rows: readonly string[]): boolean {
  let index = rows.length - 3
  if (isEmptyBufferHintRow(rows[index])) {
    return true
  }
  // Why walk: the mode banner wraps onto a second row in a narrow terminal. Only two rows of banner
  // text are walked: a blank row is a draft's status row, and a rule further up is the transcript's.
  const highestRule = Math.max(1, rows.length - 5)
  while (index > highestRule && isBannerText(rows[index] ?? '')) {
    index -= 1
  }
  return COMPOSER_FRAME_LINE.test(rows[index] ?? '') && isEmptyBufferHintRow(rows[index - 1])
}

function cursorRestsInEmptyFramedComposer(cursor: TerminalCursorContext | null): boolean {
  return (
    cursor !== null &&
    EMPTY_PROMPT_BEFORE_CURSOR_RE.test(cursor.beforeCursor) &&
    COMPOSER_TOP_FRAME_PREFIX.test(cursor.rows.at(-2) ?? '') &&
    hasPinnedEmptyBufferHint(cursor.rows) &&
    cursor.rowsBelow.some((row) => COMPOSER_FRAME_LINE.test(row))
  )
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
  return (
    // Why the placeholder too: screen-reader mode draws the composer without rules.
    (screen.includes('type your message or @path/to/file') ||
      cursorRestsInEmptyFramedComposer(readCursor(COMPOSER_CURSOR_ROWS))) &&
    !screen.includes("don't trust and exit")
  )
}
