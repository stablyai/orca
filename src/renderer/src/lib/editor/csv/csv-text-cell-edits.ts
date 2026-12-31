import { measureUtf8ByteLength } from '#shared/text/utf8-byte-limits'
import { assertCsvTableEditBytes } from './csv-table-edit-budget'
import { CSV_RECORD_BYTES } from './csv-byte-index'
import {
  CSV_SNIFF_RECORDS,
  detectCsvDelimiter,
  isBlankCsvSniffText
} from './csv-delimiter-detection'
import { CSV_PAGED_PREVIEW_BYTES } from './csv-file-limits'
import { csvRecordTokens } from './csv-source-record'
import { parseCsv } from './csv-parse'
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
    // A short row shows blank cells without storing the extra separators.
    if (edit.value === (row[edit.column] ?? '')) {
      continue
    }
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
  return preserveCsvDelimiter(document, entries, parts, bytes)
}

function preserveCsvDelimiter(
  document: CsvTextDocument,
  entries: [number, string[]][],
  parts: string[],
  bytes: number
): string {
  const result = parts.join('')
  if (bytes >= CSV_PAGED_PREVIEW_BYTES) {
    return result
  }

  const otherDelimiters = [',', ';', '\t'].filter((delimiter) => delimiter !== document.delimiter)
  const hasOtherDelimiter = (
    [row, values]: [number, string[]],
    when: 'before' | 'after'
  ): boolean =>
    values.some((value, column) => {
      const original = document.rows[row]![column] ?? ''
      const field = when === 'before' ? original : value
      return value !== original && otherDelimiters.some((delimiter) => field.includes(delimiter))
    })
  // Auto skips blank records and ignores edge tabs when breaking a header tie.
  const changesSample = entries.some(([row], index) => {
    const before = document.source.slice(document.starts[row], document.contentEnds[row])
    const after = parts[index * 2 + 1]!
    return (
      isBlankCsvSniffText(before) !== isBlankCsvSniffText(after) ||
      (document.delimiter === '\t' && before.trim().includes('\t') && !after.trim().includes('\t'))
    )
  })
  if (
    !changesSample &&
    !entries.some(
      (entry) => hasOtherDelimiter(entry, 'after') || hasOtherDelimiter(entry, 'before')
    )
  ) {
    return result
  }
  const detected = detectCsvDelimiter(document.filePath, result)
  if (detected === document.delimiter) {
    return result
  }

  // A delimiter the user picked by hand is no reason to requote data rows.
  const wasDetected = detectCsvDelimiter(document.filePath, document.source) === document.delimiter
  let extra = 0
  const joinIfDetected = (): string | null => {
    if (bytes + extra >= CSV_PAGED_PREVIEW_BYTES) {
      return null
    }
    const candidate = parts.join('')
    return detectCsvDelimiter(document.filePath, candidate) === document.delimiter
      ? candidate
      : null
  }
  let header = ''
  let protectHeader = changesSample
  let sampled = 0
  let edited = 0
  for (let row = 0; edited < entries.length && sampled < CSV_SNIFF_RECORDS; row += 1) {
    const entry = entries[edited]!
    const isEdited = entry[0] === row
    // Untouched spans alternate with edited records.
    const part = edited * 2 + 1
    const record = isEdited
      ? parts[part]!
      : document.source.slice(document.starts[row], document.contentEnds[row])
    if (isEdited) {
      edited += 1
    }
    if (isBlankCsvSniffText(record)) {
      continue
    }
    sampled += 1
    header ||= record
    protectHeader ||= isEdited && hasOtherDelimiter(entry, 'before')
    if (isEdited && (sampled === 1 || wasDetected) && hasOtherDelimiter(entry, 'after')) {
      parts[part] = serializeCsvRecord(
        entry[1],
        document.delimiter,
        document.rows[row]!,
        csvRecordTokens(document, row),
        { quoteIfContains: otherDelimiters }
      )
      // Only the extra ASCII quotes count toward the size limit.
      extra += parts[part].length - record.length
      // Quoting the header alone is often enough.
      const headerOnly = sampled === 1 ? joinIfDetected() : null
      if (headerOnly !== null) {
        return headerOnly
      }
    }
  }
  const quoted = extra > 0 ? joinIfDetected() : null
  if (quoted !== null || !protectHeader || !wasDetected) {
    return quoted ?? result
  }

  // The cell that tipped the balance can have no punctuation left to quote.
  return protectCsvHeaderDelimiter(document, result, header, detected, bytes)
}

export function protectCsvHeaderDelimiter(
  document: CsvTextDocument,
  result: string,
  header: string,
  detected: string,
  bytes: number
): string {
  let current = header
  let other = detected
  // Protecting a comma can reveal a tab. Auto has only two alternatives to our separator.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const quoted = quoteHeaderDelimiter(current, document.delimiter, other)
    if (quoted === current || bytes + quoted.length - header.length >= CSV_PAGED_PREVIEW_BYTES) {
      return result
    }
    const candidate = result.replace(header, () => quoted)
    other = detectCsvDelimiter(document.filePath, candidate)
    if (other === document.delimiter) {
      return candidate
    }
    current = quoted
  }
  return result
}

function quoteHeaderDelimiter(header: string, delimiter: string, detected: string): string {
  const fields: string[] = []
  parseCsv(header, delimiter, {
    stripBom: false,
    onField: (start, end) => {
      const token = header.slice(start, end)
      fields.push(token.includes(detected) && !token.includes('"') ? `"${token}"` : token)
    }
  })
  return fields.join(delimiter)
}
