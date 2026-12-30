import { CsvPreviewError } from './csv-preview-error'

export type CsvParseResult = { rows: string[][]; maxColumns: number }
export type CsvParseLimits = {
  maxCells?: number
  maxColumns?: number
  maxRecordLength?: number
  stripBom?: boolean
  requireCompleteQuotes?: boolean
  retainRows?: boolean
  onField?: (start: number, end: number) => void
  onRecord?: (start: number, contentEnd: number, end: number) => void
}

// Clipboard text can start with a literal quote. Only a whole quoted field owns tabs and newlines.
function hasClosingQuote(source: string, start: number, delimiter: string): boolean {
  for (let at = source.indexOf('"', start + 1); at !== -1; at = source.indexOf('"', at + 2)) {
    const next = source[at + 1]
    if (next !== '"') {
      return next === undefined || next === delimiter || next === '\r' || next === '\n'
    }
  }
  return false
}

export function parseCsv(
  source: string,
  delimiter = ',',
  limits: CsvParseLimits = {}
): CsvParseResult {
  const rows: string[][] = []
  let row: string[] = []
  let start = limits.stripBom !== false && source.charCodeAt(0) === 0xfeff ? 1 : 0
  let recordStart = start
  let fieldStart = start
  let parts: string[] = []
  let fieldLength = 0
  let inQuotes = false
  let hasContent = false
  let maxColumns = 0
  let cells = 0
  const appendSpan = (end: number): void => {
    if (end > start) {
      parts.push(source.slice(start, end))
      fieldLength += end - start
    }
  }
  const pushField = (end: number): void => {
    if (row.length >= (limits.maxColumns ?? Infinity) || ++cells > (limits.maxCells ?? Infinity)) {
      throw new CsvPreviewError('too-many-cells')
    }
    // Slice ordinary fields once; only escaped or interleaved quotes need a join.
    if (parts.length) {
      appendSpan(end)
      row.push(parts.join(''))
    } else {
      row.push(source.slice(start, end))
    }
    limits.onField?.(fieldStart, end)
    parts = []
    fieldLength = 0
    start = end + 1
    fieldStart = start
  }
  const pushRow = (end: number, next: number): void => {
    if (end - recordStart > (limits.maxRecordLength ?? Infinity)) {
      throw new CsvPreviewError('record-too-large')
    }
    pushField(end)
    maxColumns = Math.max(maxColumns, row.length)
    if (limits.retainRows !== false) {
      rows.push(row)
    }
    limits.onRecord?.(recordStart, end, next)
    row = []
    hasContent = false
    start = next
    recordStart = next
    fieldStart = next
  }
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i]
    if (
      i - recordStart >= (limits.maxRecordLength ?? Infinity) &&
      (inQuotes || (ch !== '\r' && ch !== '\n'))
    ) {
      throw new CsvPreviewError('record-too-large')
    }
    if (inQuotes) {
      if (ch === '"') {
        appendSpan(i)
        if (source[i + 1] === '"') {
          parts.push('"')
          fieldLength += 1
          i += 1
        } else {
          inQuotes = false
        }
        start = i + 1
      }
      continue
    }
    if (
      ch === '"' &&
      fieldLength + i - start === 0 &&
      (!limits.requireCompleteQuotes || hasClosingQuote(source, i, delimiter))
    ) {
      inQuotes = true
      hasContent = true
      start = i + 1
    } else if (ch === delimiter) {
      pushField(i)
      hasContent = true
    } else if (ch === '\r' || ch === '\n') {
      const end = i
      if (ch === '\r' && source[i + 1] === '\n') {
        i += 1
      }
      pushRow(end, i + 1)
    } else {
      hasContent = true
    }
  }
  if (hasContent || row.length) {
    pushRow(source.length, source.length)
  }
  return { rows, maxColumns }
}
