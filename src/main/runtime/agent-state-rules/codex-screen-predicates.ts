import { CODEX_STOCK_PLACEHOLDERS } from '#shared/terminal/input/terminal-composer-stock-placeholder'
import { isUnblockedAfter } from './blocked-text-layer'

// 0.150–0.157 box model: loading; 0.158 shows bare loading below the title.
const CODEX_HEADER_LOADING_RE = /(?:model|directory):\s+loading|^\s*loading\s*$/m
// 0.158 has no box boundary before chat.
const CODEX_HEADER_LINES = 6
// Ultra effort draws the prompt as ».
const CODEX_COMPOSER_PROMPT_RE = /^[\u203A\u00BB] /
// Sent prompts, menu choices and shell mode start like the composer, so only the lowest such row is live.
const CODEX_PROMPT_ROW_RE = /^(?:\s*[\u203A\u00BB]|!(?:\s|$))/
// Below its composer Codex draws only its border and indented rows; answers, pagers and input views start in column 0.
const CODEX_COLUMN_ZERO_TEXT_RE = /^\S/
// 0.174 and later rule off the composer when the terminal reports no background color.
const CODEX_COMPOSER_BORDER_RE = /^\u2500+\s*$/
const LOWERCASE_PLACEHOLDERS = new Set(
  Array.from(CODEX_STOCK_PLACEHOLDERS, (placeholder) => placeholder.toLowerCase())
)
// Reasoning summaries replace working; remapped interrupt keys retain this suffix.
const CODEX_BUSY_STATUS_MARKER = 'to interrupt)'
// Only the tip separates status from composer in the 120x40 corpus.
const CODEX_STATUS_TIP_PREFIX = '└ tip:'

// Chat can quote header markers and loading text.
function findCodexHeader(screen: string): { index: number; text: string } | null {
  const index = screen.indexOf('openai codex')
  if (index === -1) {
    return null
  }
  const boxEnd = screen.indexOf('╰', index)
  const text = screen
    .slice(index, boxEnd === -1 ? undefined : boxEnd)
    .split('\n', CODEX_HEADER_LINES)
    .join('\n')
  return { index, text }
}

/** Cell-diff header repaints require the grid; folded text cannot reconstruct them. */
export function isCodexHeaderReadyScreen(screen: string): boolean {
  const header = findCodexHeader(screen)
  return (
    header !== null &&
    header.text.includes('model:') &&
    header.text.includes('directory:') &&
    !CODEX_HEADER_LOADING_RE.test(header.text) &&
    isUnblockedAfter(screen, header.index)
  )
}

/** 0.158 lacks model/directory headers; long sessions can scroll the header away.
 * Dialogs replace the composer, so quoted questions must not block it. Mid-turn safety relies on quiescence;
 * tui.animations=false, tui.effects.progress=false or a tui.terminal_title without activity/spinner removes it. */
export function isCodexComposerReadyScreen(screen: string): boolean {
  return findCodexReadyComposerRow(screen) !== null
}

export function findCodexReadyComposerRow(screen: string): number | null {
  const lines = screen.split('\n')
  const composer = lines.findLastIndex((line) => CODEX_PROMPT_ROW_RE.test(line))
  if (
    composer === -1 ||
    !isEmptyComposerRow(lines[composer]) ||
    rowsBelowComposer(lines, composer).some((line) => CODEX_COLUMN_ZERO_TEXT_RE.test(line)) ||
    hasBusyStatusRowAbove(lines, composer)
  ) {
    return null
  }
  const header = findCodexHeader(screen)
  return header !== null && CODEX_HEADER_LOADING_RE.test(header.text) ? null : composer
}

// Whole-row matching excludes placeholders quoted in chat/pagers.
function isEmptyComposerRow(row: string): boolean {
  return CODEX_COMPOSER_PROMPT_RE.test(row) && LOWERCASE_PLACEHOLDERS.has(row.slice(2).trimEnd())
}

function isComposerBorder(row: string | undefined): boolean {
  return row !== undefined && CODEX_COMPOSER_BORDER_RE.test(row)
}

function rowsBelowComposer(lines: readonly string[], composer: number): readonly string[] {
  return lines.slice(composer + (isComposerBorder(lines[composer + 1]) ? 2 : 1))
}

function rowsAboveComposer(lines: readonly string[], composer: number): readonly string[] {
  return lines.slice(0, isComposerBorder(lines[composer - 1]) ? composer - 1 : composer)
}

// Earlier answers can quote the busy marker; inspect only the adjacent status row.
function hasBusyStatusRowAbove(lines: readonly string[], composer: number): boolean {
  const above = rowsAboveComposer(lines, composer).filter((line) => line.trim() !== '')
  const row = above.at(-1)?.trimStart().startsWith(CODEX_STATUS_TIP_PREFIX)
    ? above.at(-2)
    : above.at(-1)
  return row?.includes(CODEX_BUSY_STATUS_MARKER) ?? false
}
