import type {
  RuntimeTerminalRead,
  RuntimeTerminalRowMetadata
} from '#shared/terminal/runtime/runtime-terminal-contracts'

const DISPATCH_CAPABILITY_PATTERN = /\bdcap_[A-Za-z0-9_-]{20,}\b/g
const WRAP_LINE_BREAK_SOURCE = String.raw`(?:[ \t]*\\?(?:\r\n|\r|\n)|(?:\\r\\n|\\r|\\n))[ \t]*`
const WRAP_LINE_BREAK_RE = new RegExp(WRAP_LINE_BREAK_SOURCE, 'g')
const WRAPPED_DISPATCH_CAPABILITY_PATTERN = new RegExp(
  String.raw`(?:\b|(?<=\\[nrt]))d(?:${WRAP_LINE_BREAK_SOURCE})?c(?:${WRAP_LINE_BREAK_SOURCE})?a(?:${WRAP_LINE_BREAK_SOURCE})?p(?:${WRAP_LINE_BREAK_SOURCE})?_[A-Za-z0-9_-]*(?:${WRAP_LINE_BREAK_SOURCE}(?![Rr][Ee][Aa][Ss][Oo][Nn]:)[A-Za-z0-9_-]+)*\b`,
  'g'
)
const REAL_LINE_BREAK_RE = /\r\n|\r|\n/g
const ESCAPED_LINE_BREAK_RE = /\\r\\n|\\r|\\n/g
const DISPATCH_CAPABILITY_MIN_LENGTH = 'dcap_'.length + 20
const DISPATCH_CAPABILITY_REDACTION = '[dispatch capability redacted]'
const TERMINAL_REDACTION_WARNING = 'Dispatch capability tokens were redacted from terminal output.'
const WRAP_COVERAGE_WARNING =
  'Terminal wrap information was unavailable; capability masking used complete lines.'

export function replaceDispatchCapabilities(value: string): { value: string; redacted: boolean } {
  DISPATCH_CAPABILITY_PATTERN.lastIndex = 0
  const redacted = DISPATCH_CAPABILITY_PATTERN.test(value)
  DISPATCH_CAPABILITY_PATTERN.lastIndex = 0
  return {
    value: redacted
      ? value.replace(DISPATCH_CAPABILITY_PATTERN, DISPATCH_CAPABILITY_REDACTION)
      : value,
    redacted
  }
}

/**
 * Masks `dcap_...` tokens including tokens split across line breaks (CR/LF, shell `\`, or
 * JSON-escaped `\n`), marking every consumed line so redacted continuations are never invisible.
 * Reports `wrapped` when a multi-line match extends past `minWrappedOffset` so callers refuse allow.
 */
export function replaceWrappedDispatchCapabilities(
  value: string,
  minWrappedOffset = 0
): {
  value: string
  redacted: boolean
  wrapped: boolean
} {
  let redacted = false
  let wrapped = false
  const replaced = value.replace(WRAPPED_DISPATCH_CAPABILITY_PATTERN, (match, offset: number) => {
    const compact = match.replace(WRAP_LINE_BREAK_RE, '')
    if (compact.length < DISPATCH_CAPABILITY_MIN_LENGTH) {
      return match
    }
    redacted = true
    if (compact.length === match.length) {
      return DISPATCH_CAPABILITY_REDACTION
    }
    if (offset + match.length > minWrappedOffset) {
      wrapped = true
    }
    const realBreaks = (match.match(REAL_LINE_BREAK_RE) ?? []).length
    if (realBreaks > 0) {
      return Array.from({ length: realBreaks + 1 }, () => DISPATCH_CAPABILITY_REDACTION).join('\n')
    }
    const escapedBreaks = (match.match(ESCAPED_LINE_BREAK_RE) ?? []).length
    return escapedBreaks > 0
      ? Array.from({ length: escapedBreaks + 1 }, () => DISPATCH_CAPABILITY_REDACTION).join('\\n')
      : DISPATCH_CAPABILITY_REDACTION
  })
  return { value: replaced, redacted, wrapped }
}

/** Serializes a JSON payload after masking inline and newline-split dispatch capabilities in string values. */
export function stringifyRedactedPayload(payload: Record<string, unknown>): string {
  return JSON.stringify(payload, (_key, value: unknown) =>
    typeof value === 'string' ? replaceWrappedDispatchCapabilities(value).value : value
  )
}

type LogicalTerminalLine = { startRow: number; endRow: number; text: string }

/** Joins emulator soft-wrapped rows into logical lines while recording each line's physical row span. */
export function buildSoftWrappedLogicalLines(
  rawLines: readonly string[],
  rows?: readonly RuntimeTerminalRowMetadata[]
): LogicalTerminalLine[] {
  const hasWrap = validRows(rawLines, rows)
  const logical: LogicalTerminalLine[] = []
  for (let i = 0; i < rawLines.length; i += 1) {
    const prev = logical.at(-1)
    if (prev && hasWrap && rows[i].wrapped) {
      prev.text += `${rows[i - 1].trailingSpaces > 0 ? ' ' : ''}${rawLines[i]}`
      prev.endRow = i
    } else {
      logical.push({ startRow: i, endRow: i, text: rawLines[i].trim() })
    }
  }
  return logical
}

function validRows(
  lines: readonly string[],
  rows: readonly RuntimeTerminalRowMetadata[] | undefined
): rows is readonly RuntimeTerminalRowMetadata[] {
  return (
    Array.isArray(rows) &&
    rows.length === lines.length &&
    rows.every(
      (row) =>
        typeof row === 'object' &&
        row !== null &&
        typeof row.wrapped === 'boolean' &&
        Number.isSafeInteger(row.trailingSpaces) &&
        row.trailingSpaces >= 0
    )
  )
}

type RowSpan = { row: number; start: number; end: number }
type RowEdit = { start: number; end: number; replacement: string }

function redactLogicalRows(lines: readonly string[], rows: readonly RuntimeTerminalRowMetadata[]) {
  const edits: RowEdit[][] = lines.map(() => [])
  const parts: string[] = []
  const spans: RowSpan[] = []
  let offset = 0
  let redacted = false
  function flush(): void {
    let spanIndex = 0
    for (const match of parts.join('').matchAll(DISPATCH_CAPABILITY_PATTERN)) {
      if (match.index === undefined) {
        continue
      }
      redacted = true
      const start = match.index
      const end = start + match[0].length
      while (spanIndex < spans.length && spans[spanIndex].end <= start) {
        spanIndex += 1
      }
      let cursor = spanIndex
      while (cursor < spans.length && spans[cursor].start < end) {
        const span = spans[cursor]
        const from = Math.max(start, span.start)
        const to = Math.min(end, span.end)
        if (from < to) {
          edits[span.row].push({
            start: from - span.start,
            end: to - span.start,
            replacement: start >= span.start ? DISPATCH_CAPABILITY_REDACTION : ''
          })
        }
        cursor += 1
      }
    }
    parts.length = 0
    spans.length = 0
    offset = 0
  }
  lines.forEach((line, row) => {
    if (row > 0 && !rows[row].wrapped) {
      flush()
    }
    spans.push({ row, start: offset, end: offset + line.length })
    parts.push(line)
    offset += line.length
    // One space preserves the token boundary without allocating host-reported padding.
    if (rows[row].trailingSpaces > 0) {
      parts.push(' ')
      offset += 1
    }
  })
  flush()
  return {
    lines: lines.map((line, row) => {
      const pieces: string[] = []
      let cursor = 0
      for (const edit of edits[row]) {
        pieces.push(line.slice(cursor, edit.start), edit.replacement)
        cursor = edit.end
      }
      pieces.push(line.slice(cursor))
      return pieces.join('')
    }),
    redacted
  }
}

export function redactWorkerTerminalLines(
  lines: readonly string[],
  rows?: readonly RuntimeTerminalRowMetadata[]
): { lines: string[]; warnings: string[] } {
  let redacted = false
  let output: string[]
  if (validRows(lines, rows)) {
    const result = redactLogicalRows(lines, rows)
    output = result.lines
    redacted = result.redacted
  } else {
    output = lines.map((line) => {
      const result = replaceDispatchCapabilities(line)
      redacted ||= result.redacted
      return result.value
    })
  }
  return { lines: output, warnings: redacted ? [TERMINAL_REDACTION_WARNING] : [] }
}

export function redactWorkerTerminalView(
  terminal: Pick<RuntimeTerminalRead, 'tail' | 'tailRows' | 'unfinishedLine' | 'draft' | 'source'>
): { tail: string[]; unfinishedLine?: string; draft?: string; warnings: string[] } {
  const tail = redactWorkerTerminalLines(terminal.tail, terminal.tailRows)
  const unfinishedLine =
    terminal.unfinishedLine === undefined
      ? undefined
      : replaceDispatchCapabilities(terminal.unfinishedLine)
  const draft =
    terminal.draft === undefined ? undefined : replaceDispatchCapabilities(terminal.draft)
  return {
    tail: tail.lines,
    ...(unfinishedLine ? { unfinishedLine: unfinishedLine.value } : {}),
    ...(draft ? { draft: draft.value } : {}),
    warnings: [
      ...new Set([
        ...tail.warnings,
        ...(unfinishedLine?.redacted || draft?.redacted ? [TERMINAL_REDACTION_WARNING] : []),
        ...((terminal.source === 'screen' || terminal.source === undefined) &&
        terminal.tail.length > 0 &&
        !validRows(terminal.tail, terminal.tailRows)
          ? [WRAP_COVERAGE_WARNING]
          : [])
      ])
    ]
  }
}
