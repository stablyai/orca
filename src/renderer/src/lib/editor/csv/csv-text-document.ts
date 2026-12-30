import { measureUtf8ByteLength } from '../../../../../shared/text/utf8-byte-limits'
import { parseCsv } from './csv-parse'
import { CSV_MAX_COLUMNS, CSV_RECORD_BYTES } from './csv-byte-index'
import { assertCsvTableEditBytes } from './csv-table-edit-budget'
import { editCsvTextCells } from './csv-text-cell-edits'
import { csvRecordTokens } from './csv-source-record'
import { serializeCsvRecord } from './csv-serialization'
import { CsvPreviewError } from './csv-preview-error'
import { detectCsvDelimiter, isBlankCsvSniffText } from './csv-delimiter-detection'
import { CSV_PAGED_PREVIEW_BYTES } from './csv-file-limits'

export type CsvTextDocument = {
  source: string
  filePath: string
  delimiter: string
  rows: string[][]
  columnCount: number
  byteLength: number
  cellCount: number
  starts: Uint32Array
  contentEnds: Uint32Array
  ends: Uint32Array
  lineEnding: string
  bom: string
}

export type CsvCellEdit = { row: number; column: number; value: string }
export type CsvTableMutation =
  | { kind: 'cells'; edits: CsvCellEdit[] }
  | { kind: 'insert-rows'; at: number; rows: string[][] }
  | { kind: 'delete-rows'; rows: number[] }
  | { kind: 'insert-column'; at: number; label: string }
  | { kind: 'delete-columns'; columns: number[] }
  | { kind: 'move-column'; from: number; to: number }

export function parseCsvTextDocument(
  source: string,
  delimiter: string,
  filePath = ''
): CsvTextDocument {
  const starts: number[] = []
  const contentEnds: number[] = []
  const ends: number[] = []
  const parsed = parseCsv(source, delimiter, {
    maxCells: 1024 * 1024 + 1,
    maxColumns: CSV_MAX_COLUMNS,
    maxRecordLength: CSV_RECORD_BYTES,
    onRecord: (start, contentEnd, end) => {
      starts.push(start)
      contentEnds.push(contentEnd)
      ends.push(end)
    }
  })
  const terminated = ends.findIndex((end, index) => end > contentEnds[index]!)
  return {
    source,
    filePath,
    delimiter,
    rows: parsed.rows,
    columnCount: parsed.maxColumns,
    byteLength: measureUtf8ByteLength(source).byteLength,
    cellCount: parsed.rows.reduce((count, row) => count + row.length, 0),
    starts: Uint32Array.from(starts),
    contentEnds: Uint32Array.from(contentEnds),
    ends: Uint32Array.from(ends),
    lineEnding: terminated === -1 ? '\n' : source.slice(contentEnds[terminated], ends[terminated]),
    bom: source.startsWith('\ufeff') ? '\ufeff' : ''
  }
}

function checkedIndex(index: number, count: number, inserting = false): void {
  if (!Number.isInteger(index) || index < 0 || index >= count + (inserting ? 1 : 0)) {
    throw new CsvPreviewError('cell-missing')
  }
}

export function mutateCsvTextDocument(
  document: CsvTextDocument,
  mutation: CsvTableMutation
): string {
  if (mutation.kind === 'cells') {
    return editCsvTextCells(document, mutation.edits)
  }
  let rows = [...document.rows]
  let sourceRows = rows.map((_, index) => index)
  let columns = Array.from({ length: document.columnCount }, (_, index) => index)
  if (mutation.kind === 'insert-rows') {
    checkedIndex(mutation.at, rows.length, true)
    if (mutation.rows.some((row) => row.length > CSV_MAX_COLUMNS)) {
      throw new CsvPreviewError('column-limit')
    }
    rows = [...rows.slice(0, mutation.at), ...mutation.rows, ...rows.slice(mutation.at)]
    sourceRows = [
      ...sourceRows.slice(0, mutation.at),
      ...mutation.rows.map(() => -1),
      ...sourceRows.slice(mutation.at)
    ]
  } else if (mutation.kind === 'delete-rows') {
    for (const row of new Set(mutation.rows)) {
      checkedIndex(row, rows.length)
    }
    const deleted = new Set(mutation.rows)
    rows = rows.filter((_, index) => !deleted.has(index))
    sourceRows = sourceRows.filter((index) => !deleted.has(index))
  } else {
    if (mutation.kind === 'insert-column') {
      checkedIndex(mutation.at, columns.length, true)
      if (columns.length >= CSV_MAX_COLUMNS) {
        throw new CsvPreviewError('column-limit')
      }
      columns.splice(mutation.at, 0, -1)
    } else if (mutation.kind === 'delete-columns') {
      for (const column of new Set(mutation.columns)) {
        checkedIndex(column, columns.length)
      }
      const deleted = new Set(mutation.columns)
      columns = columns.filter((column) => !deleted.has(column))
    } else {
      checkedIndex(mutation.from, columns.length)
      checkedIndex(mutation.to, columns.length)
      const column = columns.splice(mutation.from, 1)[0]!
      columns.splice(mutation.to, 0, column)
    }
    // Column edits pad every row. Even empty cells need a separator between consecutive fields or records.
    assertCsvTableEditBytes(Math.max(0, rows.length * columns.length - 1))
    for (let index = 0; index < rows.length; index += 1) {
      const original = rows[index]!
      rows[index] = columns.map((column) =>
        column < 0
          ? index === 0 && mutation.kind === 'insert-column'
            ? mutation.label
            : ''
          : (original[column] ?? '')
      )
    }
    if (!rows.length && mutation.kind === 'insert-column') {
      rows.push([mutation.label])
      sourceRows.push(-1)
    }
    if (!columns.length) {
      return document.bom
    }
  }
  const finalTerminated = Boolean(document.ends.at(-1)! > document.contentEnds.at(-1)!)
  const parts = [document.bom]
  let bytes = document.bom ? 3 : 0
  let previousEnding = ''
  for (let index = 0; index < rows.length; index += 1) {
    const sourceRow = sourceRows[index]!
    const hasFollowing = index < rows.length - 1
    const originalEnding =
      sourceRow < 0
        ? ''
        : document.source.slice(document.contentEnds[sourceRow], document.ends[sourceRow])
    const ending = hasFollowing || finalTerminated ? originalEnding || document.lineEnding : ''
    const atDocumentStart = index === 0 && !document.bom
    if (
      sourceRow >= 0 &&
      mutation.kind !== 'insert-column' &&
      mutation.kind !== 'delete-columns' &&
      mutation.kind !== 'move-column'
    ) {
      const original = document.source.slice(
        document.starts[sourceRow],
        document.contentEnds[sourceRow]
      )
      // An empty record vanishes unterminated at EOF, or when its LF joins a preceding CR as CRLF.
      const emptyRecordLost =
        original === '' && (!ending || (previousEnding === '\r' && ending === '\n'))
      // A newly following row must not fall inside an unterminated quoted field, and a
      // record moved to the start of a BOM-less file must not begin with a raw U+FEFF.
      parts.push(
        emptyRecordLost
          ? '""'
          : (!originalEnding && hasFollowing) || (atDocumentStart && original.startsWith('\ufeff'))
            ? serializeCsvRecord(
                rows[index]!,
                document.delimiter,
                document.rows[sourceRow],
                csvRecordTokens(document, sourceRow),
                { atDocumentStart }
              )
            : original
      )
    } else {
      const tokens = sourceRow < 0 ? [] : csvRecordTokens(document, sourceRow)
      const values = sourceRow < 0 ? [] : document.rows[sourceRow]!
      parts.push(
        serializeCsvRecord(
          rows[index]!,
          document.delimiter,
          columns.map((column) => values[column] ?? ''),
          columns.map((column) => tokens[column] ?? ''),
          { atDocumentStart }
        )
      )
    }
    bytes += measureUtf8ByteLength(parts.at(-1)!).byteLength + ending.length
    assertCsvTableEditBytes(bytes)
    parts.push(ending)
    previousEnding = ending
  }
  const result = parts.join('')
  parseCsv(result, document.delimiter, {
    maxCells: 1024 * 1024 + 1,
    maxColumns: CSV_MAX_COLUMNS,
    maxRecordLength: CSV_RECORD_BYTES,
    retainRows: false,
    onRecord: (start, contentEnd) => {
      if (
        measureUtf8ByteLength(result.slice(start, contentEnd), { stopAfterBytes: CSV_RECORD_BYTES })
          .exceededLimit
      ) {
        throw new CsvPreviewError('record-limit')
      }
    }
  })
  return preserveStructuralAutoDelimiter(document, result, bytes)
}

// Like cell edits, keep the plain result when quoting cannot make Auto read the same cells back.
function preserveStructuralAutoDelimiter(
  document: CsvTextDocument,
  result: string,
  bytes: number
): string {
  if (
    detectCsvDelimiter(document.filePath, result) === document.delimiter ||
    detectCsvDelimiter(document.filePath, document.source) !== document.delimiter
  ) {
    return result
  }

  const edited = parseCsvTextDocument(result, document.delimiter, document.filePath)
  const otherDelimiters = [',', ';', '\t'].filter((delimiter) => delimiter !== document.delimiter)
  const quoteRecords = (limit: number): string => {
    const parts = [edited.bom]
    let sampled = 0
    for (let row = 0; row < edited.rows.length; row += 1) {
      const record = result.slice(edited.starts[row], edited.contentEnds[row])
      const quotable = sampled < limit && !isBlankCsvSniffText(record)
      sampled += quotable ? 1 : 0
      parts.push(
        quotable && otherDelimiters.some((delimiter) => record.includes(delimiter))
          ? serializeCsvRecord(
              edited.rows[row]!,
              document.delimiter,
              [],
              csvRecordTokens(edited, row),
              { atDocumentStart: row === 0 && !edited.bom, quoteIfContains: otherDelimiters }
            )
          : record,
        result.slice(edited.contentEnds[row], edited.ends[row])
      )
    }
    return parts.join('')
  }
  const autoKeepsCells = (candidate: string): boolean => {
    const detected = detectCsvDelimiter(document.filePath, candidate)
    if (detected === document.delimiter) {
      return true
    }
    const { rows } = parseCsv(candidate, detected)
    return (
      rows.length === edited.rows.length &&
      rows.every((cells, row) => {
        const expected = edited.rows[row]!
        return (
          cells.length === expected.length &&
          cells.every((value, column) => value === expected[column])
        )
      })
    )
  }

  // Quoting the header alone is often enough.
  for (const limit of [1, Infinity]) {
    const candidate = quoteRecords(limit)
    // Only extra ASCII quotes count toward the size limit.
    if (
      bytes + candidate.length - result.length < CSV_PAGED_PREVIEW_BYTES &&
      autoKeepsCells(candidate)
    ) {
      return candidate
    }
  }
  return result
}
