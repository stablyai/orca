import { measureUtf8ByteLength } from '../../../../../shared/text/utf8-byte-limits'
import { assertCsvTableEditBytes } from './csv-table-edit-budget'
import { CSV_RECORD_BYTES } from './csv-byte-index'
import { detectCsvDelimiter } from './csv-delimiter-detection'
import { CSV_PAGED_PREVIEW_BYTES } from './csv-file-limits'
import { csvRecordTokens } from './csv-source-record'
import { serializeCsvRecord } from './csv-serialization'
import type { CsvCellEdit, CsvTextDocument } from './csv-text-document'
import { CsvPreviewError } from './csv-preview-error'

export function editCsvTextCells(
  document: CsvTextDocument,
  edits: CsvCellEdit[],
  preservePendingDraft = false
): string {
  const changed = new Map<number, string[]>()
  for (const edit of edits) {
    if (
      !Number.isInteger(edit.row) ||
      edit.row < 0 ||
      edit.row >= document.rows.length ||
      !Number.isInteger(edit.column) ||
      edit.column < 0 ||
      edit.column >= document.columnCount
    ) {
      throw new CsvPreviewError('cell-missing')
    }
    if (!changed.has(edit.row)) {
      changed.set(edit.row, [...document.rows[edit.row]!])
    }
    const row = changed.get(edit.row)!
    while (row.length <= edit.column) {
      row.push('')
    }
    row[edit.column] = edit.value
  }
  const entries = [...changed.entries()]
    .filter(([index, values]) => {
      const original = document.rows[index]!
      return (
        values.length !== original.length ||
        values.some((value, column) => value !== original[column])
      )
    })
    .sort(([a], [b]) => a - b)
  let cells = document.cellCount
  let bytes = entries.reduce(
    (bytes, [index]) =>
      bytes -
      measureUtf8ByteLength(
        document.source.slice(document.starts[index], document.contentEnds[index])
      ).byteLength,
    document.byteLength
  )
  let previousEnd = 0
  const parts: string[] = []
  for (const [index, values] of entries) {
    const original = document.rows[index]!
    const record = serializeCsvRecord(
      values,
      document.delimiter,
      original,
      csvRecordTokens(document, index)
    )
    cells += values.length - original.length
    bytes += measureUtf8ByteLength(record).byteLength
    if (!preservePendingDraft) {
      if (cells > 1024 * 1024 + 1) {
        throw new CsvPreviewError('too-many-cells')
      }
      if (measureUtf8ByteLength(record, { stopAfterBytes: CSV_RECORD_BYTES }).exceededLimit) {
        throw new CsvPreviewError('record-too-large')
      }
      assertCsvTableEditBytes(bytes)
    }
    parts.push(document.source.slice(previousEnd, document.starts[index]), record)
    previousEnd = document.contentEnds[index]!
  }
  if (!parts.length) {
    return document.source
  }
  parts.push(document.source.slice(previousEnd))
  const result = parts.join('')
  if (document.delimiter !== ';' || bytes >= CSV_PAGED_PREVIEW_BYTES) {
    return result
  }

  // Quote changed comma cells when Auto would otherwise reinterpret the whole table with commas.
  const commaEntries = entries
    .map(([row, values], entryIndex) => ({
      entryIndex,
      row,
      values,
      original: document.rows[row]!
    }))
    .filter(({ values, original }) =>
      values.some((value, column) => value !== original[column] && value.includes(','))
    )
  if (commaEntries.length === 0) {
    return result
  }
  if (detectCsvDelimiter('', result) === document.delimiter) {
    return result
  }

  const candidateParts = [...parts]
  let extra = 0
  for (const { entryIndex, row, values, original } of commaEntries) {
    const partIndex = entryIndex * 2 + 1
    const quoted = serializeCsvRecord(
      values,
      document.delimiter,
      original,
      csvRecordTokens(document, row),
      { quoteCommas: true }
    )
    // Only the extra ASCII quotes count toward the size limit.
    extra += quoted.length - candidateParts[partIndex]!.length
    candidateParts[partIndex] = quoted
  }
  if (!extra || bytes + extra >= CSV_PAGED_PREVIEW_BYTES) {
    return result
  }
  const candidate = candidateParts.join('')
  return detectCsvDelimiter('', candidate) === document.delimiter ? candidate : result
}
