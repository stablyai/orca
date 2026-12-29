import { parseCsv } from '../../editor/csv/document/csv-parse'
import { clipboardHtmlMayHaveTable } from '../../../../../shared/clipboard/clipboard-link-html'
import { isClipboardTextByteLengthOverLimit } from '../../../../../shared/clipboard/clipboard-text'

const MAX_TABLE_CELLS = 10_000
// Bounds the synchronous parse; larger copies paste as before.
const MAX_TABLE_TEXT_BYTES = 256 * 1024

// Single pass: a regex over long backslash runs without a pipe rescans them quadratically.
// Backslashes before a pipe or line break are doubled so they can't escape `\|` or `<br>`.
function escapeCell(value: string): string {
  let out = ''
  let slashes = 0
  let previous = ''
  for (const ch of value) {
    const afterCr = previous === '\r'
    previous = ch
    if (ch === '\\') {
      slashes++
      continue
    }
    if (ch === '\n' && afterCr) {
      continue
    }
    const escaped = ch === '|' ? '\\|' : ch === '\r' || ch === '\n' ? '<br>' : null
    out += `${'\\'.repeat(escaped ? slashes * 2 : slashes)}${escaped ?? ch}`
    slashes = 0
  }
  return `${out}${'\\'.repeat(slashes)}`
}

const cell = (value: string): string => escapeCell(value).trim()

/** Spreadsheet and web-table copies carry an HTML <table> and put tab-separated rows (quoted when multiline) in text/plain, beside a picture of the table that callers drop for this Markdown; null unless it is a rectangular grid of 2+ rows and columns whose Markdown fits maxBytes, so callers can fall back to the original paste. */
export function pastedTableMarkdown(
  text: string,
  html: string | null | undefined,
  maxBytes: number
): string | null {
  if (
    !html ||
    !clipboardHtmlMayHaveTable(html) ||
    !text.includes('\t') ||
    isClipboardTextByteLengthOverLimit(text, MAX_TABLE_TEXT_BYTES)
  ) {
    return null
  }
  let rows: string[][]
  try {
    rows = parseCsv(text, '\t', { maxCells: MAX_TABLE_CELLS, stripBom: false }).rows
  } catch {
    return null
  }
  const width = rows[0]?.length ?? 0
  if (rows.length < 2 || width < 2 || rows.some((row) => row.length !== width)) {
    return null
  }
  const line = (row: string[]): string => `| ${row.map(cell).join(' | ')} |`
  const [header, ...body] = rows
  const markdown = [line(header), line(Array(width).fill('---')), ...body.map(line)].join('\n')
  return isClipboardTextByteLengthOverLimit(markdown, maxBytes) ? null : markdown
}
