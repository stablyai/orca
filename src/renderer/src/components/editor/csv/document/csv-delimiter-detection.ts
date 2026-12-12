export const CSV_DELIMITER_SNIFF_SCAN_CODE_UNITS = 64 * 1024

const LINE_FEED_CODE_UNIT = 10
const CARRIAGE_RETURN_CODE_UNIT = 13

type CsvSniffRecord = { delimiters: number; semicolons: number }

export function detectCsvDelimiter(
  filePath: string,
  content: string,
  options: { truncated?: boolean } = {}
): string {
  if (filePath.toLowerCase().endsWith('.tsv')) {
    return '\t'
  }
  // Strip the UTF-8 BOM before sniffing so it cannot affect first-cell classification.
  let text = content
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1)
  }
  // Skip blank leading lines and keep quoted header cells within the first logical record.
  const firstRecord = findFirstNonEmptyCsvSniffRecord(text)
  const tabs = countDelimiterOutsideQuotes(firstRecord, '\t')
  const semicolons = countDelimiterOutsideQuotes(firstRecord, ';')
  const commas = countDelimiterOutsideQuotes(firstRecord, ',')
  const existingDelimiter = tabs > commas ? '\t' : ','
  const existingCount = Math.max(tabs, commas)
  const truncated = options.truncated ?? false
  if (semicolons === 0 || semicolons < existingCount) {
    // A header tab can tie a comma too: only consistent columns across complete records break the tie.
    return tiedTabDelimiter(text, truncated, tabs, commas) ?? existingDelimiter
  }

  const existingRecords = sampleCsvDelimiterCounts(text, existingDelimiter, truncated)
  const existingConsistent = hasConsistentCsvColumns(existingRecords)
  if (semicolons > existingCount) {
    // Header punctuation should not replace an otherwise consistent comma/tab table.
    const firstSemicolonCount = existingRecords[0]?.semicolons
    return existingConsistent &&
      existingRecords.some((record) => record.semicolons !== firstSemicolonCount)
      ? existingDelimiter
      : ';'
  }

  // Break a header tie only when neither semicolon nor the existing delimiter forms consistent columns.
  if (existingConsistent) {
    return existingDelimiter
  }
  if (hasConsistentCsvColumns(sampleCsvDelimiterCounts(text, ';', truncated))) {
    return ';'
  }
  return tiedTabDelimiter(text, truncated, tabs, commas) ?? existingDelimiter
}

// A header tab that merely ties a header comma and semicolon count still wins when it alone forms
// consistent columns across complete records, since the comma sample is not the table's delimiter.
function tiedTabDelimiter(
  text: string,
  truncated: boolean,
  tabs: number,
  commas: number
): string | null {
  return tabs > 0 &&
    tabs === commas &&
    hasConsistentCsvColumns(sampleCsvDelimiterCounts(text, '\t', truncated)) &&
    !hasConsistentCsvColumns(sampleCsvDelimiterCounts(text, ',', truncated))
    ? '\t'
    : null
}

function sampleCsvDelimiterCounts(
  text: string,
  delimiter: string,
  truncated: boolean
): CsvSniffRecord[] {
  const scanLength = Math.min(text.length, CSV_DELIMITER_SNIFF_SCAN_CODE_UNITS)
  const records: CsvSniffRecord[] = []
  let delimiters = 0
  let semicolons = 0
  let inQuotes = false
  let fieldIsEmpty = true
  let hasContent = false
  const pushRecord = (): void => {
    if (hasContent) {
      records.push({ delimiters, semicolons })
    }
    delimiters = 0
    semicolons = 0
    fieldIsEmpty = true
    hasContent = false
  }

  for (let index = 0; index < scanLength && records.length < 8; index += 1) {
    const ch = text[index]
    if (inQuotes) {
      if (ch === '"') {
        if (text[index + 1] === '"' && index + 1 < scanLength) {
          fieldIsEmpty = false
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        fieldIsEmpty = false
      }
      continue
    }
    if (ch === '"' && fieldIsEmpty) {
      inQuotes = true
      hasContent = true
      continue
    }
    if (ch === '\r' || ch === '\n') {
      pushRecord()
      if (ch === '\r' && text[index + 1] === '\n') {
        index += 1
      }
      continue
    }
    if (ch === delimiter) {
      delimiters += 1
      fieldIsEmpty = true
    } else {
      fieldIsEmpty = false
    }
    if (ch === ';') {
      semicolons += 1
    }
    hasContent ||= !isCsvSniffWhitespace(text.charCodeAt(index))
  }
  // A truncated prefix ends mid-record, so its unterminated tail is not a complete row.
  if (!truncated && scanLength === text.length && records.length < 8 && !inQuotes) {
    pushRecord()
  }
  return records
}

function hasConsistentCsvColumns(records: CsvSniffRecord[]): boolean {
  const first = records[0]
  return Boolean(
    first &&
    first.delimiters > 0 &&
    records.length > 1 &&
    records.every((record) => record.delimiters === first.delimiters)
  )
}

function findFirstNonEmptyCsvSniffRecord(text: string): string {
  // Scan a representative record without allocating an array entry per pasted/dropped row.
  const scanLength = Math.min(text.length, CSV_DELIMITER_SNIFF_SCAN_CODE_UNITS)
  let recordStart = 0
  let recordHasContent = false
  let inQuotes = false
  let fieldIsEmpty = true
  let quoteStartedAtFieldStart = false

  for (let index = 0; index < scanLength; index += 1) {
    const codeUnit = text.charCodeAt(index)
    if (
      (codeUnit === LINE_FEED_CODE_UNIT || codeUnit === CARRIAGE_RETURN_CODE_UNIT) &&
      !(inQuotes && quoteStartedAtFieldStart)
    ) {
      if (recordHasContent) {
        return text.slice(recordStart, index)
      }
      if (
        codeUnit === CARRIAGE_RETURN_CODE_UNIT &&
        index + 1 < scanLength &&
        text.charCodeAt(index + 1) === LINE_FEED_CODE_UNIT
      ) {
        index += 1
      }
      recordStart = index + 1
      fieldIsEmpty = true
      continue
    }
    // Mid-cell quotes shield delimiters, but only field-leading quotes extend the record.
    if (codeUnit === 0x22) {
      if (inQuotes && index + 1 < scanLength && text.charCodeAt(index + 1) === 0x22) {
        index += 1
      } else {
        if (!inQuotes) {
          quoteStartedAtFieldStart = fieldIsEmpty
        }
        inQuotes = !inQuotes
      }
      fieldIsEmpty = false
    } else if (!inQuotes) {
      fieldIsEmpty = codeUnit === 0x2c || codeUnit === 0x3b || codeUnit === 0x09
    }
    if (!recordHasContent && !isCsvSniffWhitespace(codeUnit)) {
      recordHasContent = true
    }
  }

  return recordHasContent ? text.slice(recordStart, scanLength) : ''
}

function isCsvSniffWhitespace(codeUnit: number): boolean {
  return (
    codeUnit === 0x09 ||
    codeUnit === 0x0b ||
    codeUnit === 0x0c ||
    codeUnit === 0x20 ||
    codeUnit === 0xa0
  )
}

function countDelimiterOutsideQuotes(line: string, delimiter: string): number {
  let count = 0
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i += 1
      } else {
        inQuotes = !inQuotes
      }
      continue
    }
    if (!inQuotes && ch === delimiter) {
      count += 1
    }
  }
  return count
}
