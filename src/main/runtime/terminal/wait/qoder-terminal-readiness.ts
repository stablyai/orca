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
const TRIMMED_EMPTY_BUFFER_HINT_RE = new RegExp(`^\\s*${QODER_EMPTY_BUFFER_HINT}\\s*$`)
const CHINESE_PLACEHOLDER_LINE_RE =
  /^\s*(?:[>*]\s*)?\u8f93\u5165\u6d88\u606f\u6216 @path\/to\/file\s*$/i
const DISMISS_PLACEHOLDER_LINE_RE =
  /^\s*(?:[>*]\s*)?(?:\u8f93\u5165\u6d88\u606f\u6216|type your message or) @path\/to\/file\s*$/i
const PROMPT_LINE_RE = /^\s*[>*](?:\s|$)/
const ACTIVE_PROMPT_DRAFT_LINE_RE = /^\s*[>*]\s+\S/
const TRUST_ROW_PREFIX = String.raw`^[^\S\n]*(?:[\u2502\u2503\u2551|][^\S\n]*)?(?:[>\u276f\u203a*\u25b8\u25b6\u2022][^\S\n]*)?(?:(?:\d{1,2}[.)\u3001\uff0e\uff09:\uff1a]|[\u2460-\u2473][.)\u3001\uff0e\uff09:\uff1a]?|[(\uff08\[]\d{1,2}[)\uff09\]])[^\S\n]*)?`
const TRUST_ROW_SUFFIX = String.raw`[^\S\n]*(?:[\u2502\u2503\u2551|][^\S\n]*)?$`
const trustRow = (chars: string): RegExp =>
  new RegExp(`${TRUST_ROW_PREFIX}${chars}${TRUST_ROW_SUFFIX}`, 'gm')
export const CHINESE_TRUST_EXIT_RE = trustRow(
  String.raw`\u4e0d\s*\u4fe1\s*\u4efb\s*\u5e76\s*\u9000\s*\u51fa`
)
export const CHINESE_TRUST_CHOICE_RE = trustRow(
  String.raw`\u4fe1\s*\u4efb\s*\u6587\s*\u4ef6\s*\u5939`
)

// The status row sits on the composer's top frame, or on the rule above the mode banner (up to three rows
// in a narrow terminal). Any rule higher up belongs to the transcript.
function statusRowShowsEmptyBufferHint(
  rows: readonly string[],
  hintRe = EMPTY_BUFFER_HINT_RE
): boolean {
  const topFrame = rows.length - 2
  const bannerRule = rows.slice(0, topFrame).findLastIndex((row) => COMPOSER_FRAME_LINE.test(row))
  return [topFrame, bannerRule].some((rule) => hintRe.test((rows[rule - 1] ?? '').toLowerCase()))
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

function showsActiveChineseComposerPlaceholder(
  nonBlankLines: readonly string[],
  placeholderRe = CHINESE_PLACEHOLDER_LINE_RE
): boolean {
  const tailStart = Math.max(0, nonBlankLines.length - 6)
  for (let i = nonBlankLines.length - 1; i >= tailStart; i -= 1) {
    if (!placeholderRe.test(nonBlankLines[i])) {
      continue
    }
    const below = nonBlankLines.slice(i + 1)
    const rulesBelow = below.filter((row) => COMPOSER_FRAME_LINE.test(row)).length
    return rulesBelow <= 1 && !below.some((row) => ACTIVE_PROMPT_DRAFT_LINE_RE.test(row))
  }
  return false
}

function showsFramedSuggestion(rows: readonly string[]): boolean {
  return rows.some(
    (row, i) =>
      i > 0 &&
      PROMPT_LINE_RE.test(row) &&
      COMPOSER_TOP_FRAME_PREFIX.test(rows[i - 1]) &&
      rows.slice(i + 1).some((below) => COMPOSER_FRAME_LINE.test(below)) &&
      statusRowShowsEmptyBufferHint(
        rows.slice(Math.max(0, i - COMPOSER_CURSOR_ROWS), i + 1),
        TRIMMED_EMPTY_BUFFER_HINT_RE
      )
  )
}

/** Start offset of the last standalone Chinese trust exit row unless a later composer dismisses it. */
export function findActiveChineseTrustExit(text: string): number {
  const lastExit =
    text.includes('\u4e0d') && text.includes('\u51fa')
      ? [...text.matchAll(CHINESE_TRUST_EXIT_RE)].at(-1)
      : undefined
  if (!lastExit) {
    return -1
  }
  const rows = text.slice(lastExit.index + lastExit[0].length).split('\n')
  return showsActiveChineseComposerPlaceholder(
    rows.filter((line) => line.trim().length > 0),
    DISMISS_PLACEHOLDER_LINE_RE
  ) || showsFramedSuggestion(rows)
    ? -1
    : lastExit.index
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
      showsActiveChineseComposerPlaceholder(nonBlankLines) ||
      cursorRestsInEmptyFramedComposer(readCursor(COMPOSER_CURSOR_ROWS))) &&
    !screen.includes("don't trust and exit") &&
    findActiveChineseTrustExit(screen) === -1
  )
}
