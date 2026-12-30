import {
  CLIPBOARD_TEXT_WRITE_MAX_BYTES,
  assertClipboardTextWithinLimit,
  assertClipboardTextWriteWithinLimit
} from '../../../../../../../shared/clipboard/clipboard-text'
import { CSV_MAX_COLUMNS, CSV_RECORD_BYTES } from '@/lib/editor/csv/csv-byte-index'
import { measureUtf8ByteLength } from '../../../../../../../shared/text/utf8-byte-limits'
import { parseCsv } from '@/lib/editor/csv/csv-parse'
import { serializeCsvCell } from '@/lib/editor/csv/csv-serialization'
import { csvSelectionBounds, type CsvCellSelection } from '../../grid/csv-cell-selection'
import { csvSourceRow } from '../csv-inspection'
import type { CsvCellEdit } from '@/lib/editor/csv/csv-text-document'
import { CsvPreviewError } from '@/lib/editor/csv/csv-preview-error'

const CLIPBOARD_CELLS = 1024 * 1024
// Paste reads a quote later in a cell as plain text, so `5" pipe` copies as it is.
const CELL_NEEDS_QUOTES = /^["\ufeff]|[\t\r\n]/
// Early stop sized to the largest TSV copy of a record that fits: copy can double quotes and add
// two per field. editCsvTextCells still checks the destination record bytes.
const CSV_PASTE_MAX_TSV_RECORD_LENGTH = 2 * CSV_RECORD_BYTES + 2 * CSV_MAX_COLUMNS

export function copyCsvSelection(
  selection: CsvCellSelection,
  rows: readonly string[][],
  inspectionRows: readonly number[] | null
): string {
  const bounds = csvSelectionBounds(selection)
  const records: string[] = []
  let cells = 0
  let bytes = 0
  for (let row = bounds.firstRow; row <= bounds.lastRow; row += 1) {
    const source = rows[csvSourceRow(row, inspectionRows)]
    if (!source) {
      throw new CsvPreviewError('row-missing')
    }
    const values: string[] = []
    for (let column = bounds.firstColumn; column <= bounds.lastColumn; column += 1) {
      if (++cells > CLIPBOARD_CELLS) {
        throw new CsvPreviewError('copy-too-many-cells')
      }
      const cell = source[column] ?? ''
      values.push(CELL_NEEDS_QUOTES.test(cell) ? serializeCsvCell(cell, '\t', true) : cell)
    }
    const fields = values.join('\t')
    // Paste would read a bare empty last line as the final newline and drop the row.
    const record = fields === '' && row > bounds.firstRow && row === bounds.lastRow ? '""' : fields
    bytes +=
      measureUtf8ByteLength(record, { stopAfterBytes: CLIPBOARD_TEXT_WRITE_MAX_BYTES }).byteLength +
      (records.length ? 1 : 0)
    if (bytes > CLIPBOARD_TEXT_WRITE_MAX_BYTES) {
      throw new CsvPreviewError('copy-too-large')
    }
    records.push(record)
  }
  return assertClipboardTextWriteWithinLimit(records.join('\n'))
}

export function pasteCsvSelection(
  text: string,
  selection: CsvCellSelection,
  rows: readonly string[][],
  columnCount: number,
  inspectionRows: readonly number[] | null
): CsvCellEdit[] {
  assertClipboardTextWithinLimit(text)
  const pasted =
    text === ''
      ? [['']]
      : parseCsv(text, '\t', {
          maxCells: CLIPBOARD_CELLS,
          maxColumns: CSV_MAX_COLUMNS,
          maxRecordLength: CSV_PASTE_MAX_TSV_RECORD_LENGTH,
          requireCompleteQuotes: true,
          stripBom: false
        }).rows
  const bounds = csvSelectionBounds(selection)
  const fill = pasted.length === 1 && pasted[0]?.length === 1
  const height = fill ? bounds.lastRow - bounds.firstRow + 1 : pasted.length
  const width = fill
    ? bounds.lastColumn - bounds.firstColumn + 1
    : pasted.reduce((maximum, row) => Math.max(maximum, row.length), 0)
  const viewRowCount = inspectionRows ? inspectionRows.length + 1 : rows.length
  if (bounds.firstRow + height > viewRowCount || bounds.firstColumn + width > columnCount) {
    throw new CsvPreviewError('paste-exceeds-table')
  }
  if (height * width > CLIPBOARD_CELLS) {
    throw new CsvPreviewError('paste-too-many-cells')
  }
  const edits: CsvCellEdit[] = []
  for (let row = 0; row < height; row += 1) {
    const rowWidth = fill ? width : pasted[row]!.length
    for (let column = 0; column < rowWidth; column += 1) {
      edits.push({
        row: csvSourceRow(bounds.firstRow + row, inspectionRows),
        column: bounds.firstColumn + column,
        value: fill ? pasted[0]![0]! : pasted[row]![column]!
      })
    }
  }
  return edits
}
