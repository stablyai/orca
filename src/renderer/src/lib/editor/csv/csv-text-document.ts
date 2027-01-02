import { measureUtf8ByteLength } from '#shared/text/utf8-byte-limits'
import { parseCsv } from './csv-parse'
import { CSV_MAX_COLUMNS, CSV_RECORD_BYTES } from './csv-byte-index'
import { assertCsvTableEditBytes } from './csv-table-edit-budget'
import { detectCsvDelimiter, isBlankCsvSniffText } from './csv-delimiter-detection'
import { editCsvTextCells, protectCsvHeaderDelimiter } from './csv-text-cell-edits'
import { csvRecordTokens } from './csv-source-record'
import { serializeCsvRecord } from './csv-serialization'
import { CsvPreviewError } from './csv-preview-error'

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

type CsvRowMutation = Extract<CsvTableMutation, { kind: 'insert-rows' | 'delete-rows' }>
type CsvColumnMutation = Extract<
  CsvTableMutation,
  { kind: 'insert-column' | 'delete-columns' | 'move-column' }
>

/** An editable copy of the table. `sourceRows` and `columns` hold the old index of each row and column, -1 for a new one. */
type EditedCsvTable = { rows: string[][]; sourceRows: number[]; columns: number[] }

function editCsvRows(
  { rows, sourceRows, columns }: EditedCsvTable,
  mutation: CsvRowMutation
): EditedCsvTable {
  if (mutation.kind === 'insert-rows') {
    checkedIndex(mutation.at, rows.length, true)
    if (mutation.rows.some((row) => row.length > CSV_MAX_COLUMNS)) {
      throw new CsvPreviewError('column-limit')
    }
    return {
      rows: [...rows.slice(0, mutation.at), ...mutation.rows, ...rows.slice(mutation.at)],
      sourceRows: [
        ...sourceRows.slice(0, mutation.at),
        ...mutation.rows.map(() => -1),
        ...sourceRows.slice(mutation.at)
      ],
      columns
    }
  }
  for (const row of new Set(mutation.rows)) {
    checkedIndex(row, rows.length)
  }
  const deleted = new Set(mutation.rows)
  return {
    rows: rows.filter((_, index) => !deleted.has(index)),
    sourceRows: sourceRows.filter((index) => !deleted.has(index)),
    columns
  }
}

function editCsvColumnOrder(columns: number[], mutation: CsvColumnMutation): number[] {
  if (mutation.kind === 'insert-column') {
    checkedIndex(mutation.at, columns.length, true)
    if (columns.length >= CSV_MAX_COLUMNS) {
      throw new CsvPreviewError('column-limit')
    }
    columns.splice(mutation.at, 0, -1)
    return columns
  }
  if (mutation.kind === 'delete-columns') {
    for (const column of new Set(mutation.columns)) {
      checkedIndex(column, columns.length)
    }
    const deleted = new Set(mutation.columns)
    return columns.filter((column) => !deleted.has(column))
  }
  checkedIndex(mutation.from, columns.length)
  checkedIndex(mutation.to, columns.length)
  const column = columns.splice(mutation.from, 1)[0]!
  columns.splice(mutation.to, 0, column)
  return columns
}

function editCsvColumns(
  { rows, sourceRows, columns: oldColumns }: EditedCsvTable,
  mutation: CsvColumnMutation
): EditedCsvTable {
  const columns = editCsvColumnOrder(oldColumns, mutation)
  const label = mutation.kind === 'insert-column' ? mutation.label : ''
  // Column edits pad every row. Even empty cells need a separator between consecutive fields or records.
  assertCsvTableEditBytes(Math.max(0, rows.length * columns.length - 1))
  for (let index = 0; index < rows.length; index += 1) {
    const original = rows[index]!
    rows[index] = columns.map((column) =>
      column < 0 ? (index === 0 ? label : '') : (original[column] ?? '')
    )
  }
  if (!rows.length && mutation.kind === 'insert-column') {
    rows.push([label])
    sourceRows.push(-1)
  }
  return { rows, sourceRows, columns }
}

/** Writes the edited table. Only a column edit rewrites every record; otherwise a kept row keeps its source text. */
function writeCsvRecords(
  document: CsvTextDocument,
  { rows, sourceRows, columns }: EditedCsvTable,
  columnsEdited: boolean
): { text: string; bytes: number } {
  const finalTerminated = Boolean(document.ends.at(-1)! > document.contentEnds.at(-1)!)
  const parts = [document.bom]
  let bytes = document.bom ? 3 : 0
  let previousEnding = ''
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    const sourceRow = sourceRows[index]!
    const hasFollowing = index < rows.length - 1
    const originalEnding =
      sourceRow < 0
        ? ''
        : document.source.slice(document.contentEnds[sourceRow], document.ends[sourceRow])
    const ending = hasFollowing || finalTerminated ? originalEnding || document.lineEnding : ''
    const atDocumentStart = index === 0 && !document.bom
    const record =
      sourceRow >= 0 && !columnsEdited
        ? keptCsvRecord(document, row, sourceRow, {
            atDocumentStart,
            // An empty record vanishes unterminated at EOF, or when its LF joins a preceding CR as CRLF.
            emptyIsLost: !ending || (previousEnding === '\r' && ending === '\n'),
            newlyFollowed: !originalEnding && hasFollowing
          })
        : rewrittenCsvRecord(document, row, sourceRow, columns, atDocumentStart)
    bytes += measureUtf8ByteLength(record).byteLength + ending.length
    assertCsvTableEditBytes(bytes)
    parts.push(record, ending)
    previousEnding = ending
  }
  return { text: parts.join(''), bytes }
}

function keptCsvRecord(
  document: CsvTextDocument,
  row: string[],
  sourceRow: number,
  place: { atDocumentStart: boolean; emptyIsLost: boolean; newlyFollowed: boolean }
): string {
  const original = document.source.slice(
    document.starts[sourceRow],
    document.contentEnds[sourceRow]
  )
  if (original === '' && place.emptyIsLost) {
    return '""'
  }
  // A newly following row must not fall inside an unterminated quoted field, and a
  // record moved to the start of a BOM-less file must not begin with a raw U+FEFF.
  if (place.newlyFollowed || (place.atDocumentStart && original.startsWith('\ufeff'))) {
    return serializeCsvRecord(
      row,
      document.delimiter,
      document.rows[sourceRow],
      csvRecordTokens(document, sourceRow),
      { atDocumentStart: place.atDocumentStart }
    )
  }
  return original
}

function rewrittenCsvRecord(
  document: CsvTextDocument,
  row: string[],
  sourceRow: number,
  columns: number[],
  atDocumentStart: boolean
): string {
  const tokens = sourceRow < 0 ? [] : csvRecordTokens(document, sourceRow)
  const values = sourceRow < 0 ? [] : document.rows[sourceRow]!
  return serializeCsvRecord(
    row,
    document.delimiter,
    columns.map((column) => values[column] ?? ''),
    columns.map((column) => tokens[column] ?? ''),
    { atDocumentStart }
  )
}

/** Checks the size limits of the written text and returns its first record that isn't blank. */
function checkedCsvHeader(text: string, delimiter: string): string {
  let header = ''
  parseCsv(text, delimiter, {
    maxCells: 1024 * 1024 + 1,
    maxColumns: CSV_MAX_COLUMNS,
    maxRecordLength: CSV_RECORD_BYTES,
    retainRows: false,
    onRecord: (start, contentEnd) => {
      const record = text.slice(start, contentEnd)
      if (!header && !isBlankCsvSniffText(record)) {
        header = record
      }
      if (measureUtf8ByteLength(record, { stopAfterBytes: CSV_RECORD_BYTES }).exceededLimit) {
        throw new CsvPreviewError('record-limit')
      }
    }
  })
  return header
}

export function mutateCsvTextDocument(
  document: CsvTextDocument,
  mutation: CsvTableMutation
): string {
  if (mutation.kind === 'cells') {
    return editCsvTextCells(document, mutation.edits)
  }
  const rows = [...document.rows]
  const table: EditedCsvTable = {
    rows,
    sourceRows: rows.map((_, index) => index),
    columns: Array.from({ length: document.columnCount }, (_, index) => index)
  }
  const columnsEdited = mutation.kind !== 'insert-rows' && mutation.kind !== 'delete-rows'
  const edited = columnsEdited ? editCsvColumns(table, mutation) : editCsvRows(table, mutation)
  if (columnsEdited && !edited.columns.length) {
    return document.bom
  }
  const { text, bytes } = writeCsvRecords(document, edited, columnsEdited)
  const header = checkedCsvHeader(text, document.delimiter)
  const detected = detectCsvDelimiter(document.filePath, text)
  if (
    detected === document.delimiter ||
    !header.includes(detected) ||
    detectCsvDelimiter(document.filePath, document.source) !== document.delimiter
  ) {
    return text
  }
  return protectCsvHeaderDelimiter(document, text, header, detected, bytes)
}
