import type { Token } from '../blocks/mobile-markdown-code-nodes'

/** An escaped character, an inline code span, or backticks that open none, read in order as
 *  markdown-it does; only a span has the group. */
const BACKTICKS = /\\.|(`+)(?!`).*?[^`]\1(?!`)|`+/gs

/** A line that can start a top-level GFM pipe table row (fewer than 4 leading spaces). */
const PIPE_ROW = /^ {0,3}\|/

/** A line that can start a top-level GFM table delimiter row (fewer than 4 spaces, then `|`, `-`, or `:`). */
const DELIMITER_ROW_START = /^ {0,3}[|:-]/

/** Nested container lines can keep a tab after `>` or list indent; `hasBlockTableAt` verifies exact indent. */
const NESTED_PIPE_ROW = /^[ \t]*\|/
const NESTED_DELIMITER_START = /^[ \t]*[|:-]/

/** Characters allowed anywhere in a GFM table delimiter row. */
const DELIMITER_CHARS = /^[|: \t-]+$/

/** One completed GFM table delimiter cell (`---`, `:---`, `---:`, `:---:`). */
const DELIMITER_CELL = /^:?-+:?$/

/** A partially typed leading alignment colon waiting for `-`. */
const PARTIAL_DELIMITER_COLON = /^[ \t]*:$/

/** How many trailing rows of a paragraph start after the last inline code that wraps a line. */
function rowsAfterWrappedCode(content: string): number {
  let after = 0
  for (const match of content.matchAll(BACKTICKS)) {
    if (match[1] && match[0].includes('\n')) {
      after = match.index + match[0].length
    }
  }
  const rows = content.slice(after).split('\n').length
  return after === 0 ? rows : rows - 1
}

function stripTrailingCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line
}

/** Column count markdown-it's GFM table rule reads from a pipe-started header row (0 if none). */
function tableHeaderColumns(row: string): number {
  const trimmed = row.trim()
  let count = 1
  let escaped = false
  let firstEmpty = false
  let lastEmpty = false
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]
    if (ch === '|' && !escaped) {
      if (i === 0) {
        firstEmpty = true
      }
      if (i === trimmed.length - 1) {
        lastEmpty = true
      }
      count += 1
    }
    // Matches markdown-it's escapedSplit, which treats any immediately preceded `\|` (even `\\|`) as escaped.
    escaped = ch === '\\'
  }
  if (firstEmpty) {
    count -= 1
  }
  if (lastEmpty && count > 0) {
    count -= 1
  }
  return count
}

/** When `row` is a valid incomplete GFM delimiter row for `headerColumns` columns, returns the
 *  suffix that completes it into a valid delimiter row; otherwise `null`. */
function incompleteDelimiterCompletion(
  row: string,
  headerColumns: number,
  trailingSpace: boolean
): string | null {
  const trimmed = row.trimStart()
  // Leading `- ` is a bullet list marker, which markdown-it's table rule rejects.
  if (
    trimmed[0] === '-' &&
    (trimmed.length === 1 ? trailingSpace : trimmed[1] === ' ' || trimmed[1] === '\t')
  ) {
    return null
  }
  if (!DELIMITER_CHARS.test(trimmed)) {
    return null
  }
  const cells = trimmed.split('|')
  let completed = 0
  let started = 0
  let partialColon = false
  let endsWithPipe = false
  for (let i = 0; i < cells.length; i += 1) {
    const raw = cells[i]!
    const cell = raw.trim()
    if (i < cells.length - 1) {
      if (!cell) {
        if (i === 0) {
          continue
        }
        return null
      }
      if (!DELIMITER_CELL.test(cell)) {
        return null
      }
      completed += 1
      started += 1
    } else if (!cell) {
      endsWithPipe = true
    } else if (DELIMITER_CELL.test(cell)) {
      completed += 1
      started += 1
    } else if (!trailingSpace && PARTIAL_DELIMITER_COLON.test(raw)) {
      started += 1
      partialColon = true
    } else {
      return null
    }
  }
  // markdown-it's table rule requires at least 2 characters on the delimiter row (so lone `-` is not yet a table).
  if ((completed >= headerColumns && trimmed.length >= 2) || started > headerColumns) {
    return null
  }
  if (partialColon) {
    const missing = headerColumns - started
    return missing > 0 ? `-${' | ---'.repeat(missing)}` : '-'
  }
  if (completed === headerColumns) {
    return '-'
  }
  const missing = headerColumns - completed
  if (endsWithPipe) {
    return ` ---${' | ---'.repeat(missing - 1)}`
  }
  // A bare `-` followed by ` |` would start with `- `, which markdown-it rejects as a bullet marker.
  const dash = trimmed === '-' ? '-' : ''
  return `${dash}${' | ---'.repeat(missing)}`
}

function probeBlockLines(all: readonly string[], offset: number, lastLine: number): string[] {
  const lines: string[] = []
  for (let i = offset; i <= lastLine; i += 1) {
    lines.push(stripTrailingCr(all[i]!))
  }
  return lines
}

/** Whether a nested block's last line, given a delimiter row of its own, opens a table. */
function readsAsHeaderRow(
  probe: string[],
  row: string,
  hasBlockTableAt: (source: string, line: number) => boolean
): boolean {
  const headerLine = probe.length - 1
  const rawLine = probe[headerLine]!
  const pipePos = rawLine.indexOf('|')
  if (pipePos === -1) {
    return false
  }
  const columns = tableHeaderColumns(row)
  if (columns === 0) {
    probe[headerLine] = `${rawLine} x`
  }
  probe.push(`${rawLine.slice(0, pipePos)}|${' --- |'.repeat(Math.max(1, columns))}`)
  return hasBlockTableAt(probe.join('\n'), headerLine)
}

/** How many trailing rows of a paragraph (or setext `-` heading whose underline is a forming
 *  delimiter row) belong to a still-forming GFM pipe table (0, 1, or 2). */
export function formingTableRows(
  all: readonly string[],
  offset: number,
  lastLine: number,
  holder: Token,
  content: string,
  trailingBlankLines: number,
  trailingSpace: boolean,
  hasBlockTableAt: (source: string, line: number) => boolean
): number {
  const isSetextDash = holder.type === 'heading_open' && holder.markup === '-'
  if (trailingBlankLines > (isSetextDash ? 0 : 1)) {
    return 0
  }
  const nested = holder.level > 0
  const pipeStart = nested ? NESTED_PIPE_ROW : PIPE_ROW
  const delimStart = nested ? NESTED_DELIMITER_START : DELIMITER_ROW_START

  const formsDelimiterUnder = (header: string, delimiter: string, tableRows: number): boolean => {
    const columns = pipeStart.test(header) ? tableHeaderColumns(header) : 0
    if (columns === 0) {
      return false
    }
    const completion = incompleteDelimiterCompletion(delimiter, columns, trailingSpace)
    if (completion === null || rowsAfterWrappedCode(content) < tableRows) {
      return false
    }
    if (!nested) {
      return true
    }
    const probe = probeBlockLines(all, offset, lastLine)
    probe[probe.length - 1] += completion
    return hasBlockTableAt(probe.join('\n'), lastLine - 1 - offset)
  }

  const lastBreak = content.lastIndexOf('\n')
  const last = content.slice(lastBreak + 1)
  if (isSetextDash) {
    // markdown-it took the forming delimiter row as the heading's underline, so `content` ends at the header row.
    const underline = stripTrailingCr(all[lastLine]!)
      .replace(/^[ \t>]*/, '')
      .trim()
    return formsDelimiterUnder(last, underline, 1) ? 2 : 0
  }
  if (!delimStart.test(last)) {
    return 0
  }
  if (trailingBlankLines === 0 && lastBreak !== -1) {
    const header = content.slice(content.lastIndexOf('\n', lastBreak - 1) + 1, lastBreak)
    if (formsDelimiterUnder(header, last, 2)) {
      return 2
    }
  }
  if (!pipeStart.test(last) || rowsAfterWrappedCode(content) < 1) {
    return 0
  }
  // Line 0 of a paragraph already passed markdown-it's blkIndent <= sCount < blkIndent + 4 check.
  if (!nested || lastLine === holder.map![0]) {
    return 1
  }
  return readsAsHeaderRow(probeBlockLines(all, offset, lastLine), last, hasBlockTableAt) ? 1 : 0
}
