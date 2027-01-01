const CSV_DELIMITER_SNIFF_SCAN_CODE_UNITS = 64 * 1024
export const CSV_SNIFF_RECORDS = 8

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
  const { tabs, semicolons, commas, unmatchedMidCellQuote } = countHeaderSeparators(firstRecord)
  const truncated = options.truncated || text.length > CSV_DELIMITER_SNIFF_SCAN_CODE_UNITS
  const existingCount = Math.max(tabs, commas)
  // A literal inch mark can hide every separator from the header scan. The row sampler
  // treats quotes as syntax only at a field boundary, just like the CSV reader.
  if (existingCount === 0 && semicolons === 0 && unmatchedMidCellQuote) {
    const consistent = [',', ';', '\t'].filter(
      (candidate) =>
        firstRecord.includes(candidate) &&
        hasConsistentCsvColumns(sampleCsvDelimiterCounts(text, candidate, truncated))
    )
    if (consistent.length === 1) {
      return consistent[0]
    }
  }
  if (semicolons === 0 || semicolons < existingCount) {
    const { delimiter, records } = pickCommaOrTab(text, firstRecord, commas, tabs, truncated)
    // A semicolon minority wins only over a header-only delimiter, with consistent semicolon rows.
    return semicolons > 0 &&
      delimiterAppearsOnlyInHeader(text, delimiter, truncated, records) &&
      hasConsistentCsvColumns(sampleCsvDelimiterCounts(text, ';', truncated))
      ? ';'
      : delimiter
  }

  // Semicolon ties and majorities compare against the header-count winner.
  let existingDelimiter = tabs > commas ? '\t' : ','
  if (tabs === commas) {
    existingDelimiter = pickCommaOrTab(text, firstRecord, commas, tabs, truncated).delimiter
  }
  const existingRows = sampleCsvDelimiterCounts(text, existingDelimiter, truncated)
  const existingSamples = [existingRows]
  if (existingDelimiter === ',') {
    // Commas must also hold when `;` opens fields, else quoting `Tea;"1,50"` could not hide its comma.
    existingSamples.push(
      sampleCsvDelimiterCounts(text, ',', truncated, { semicolonOpensField: true })
    )
  }
  const existingConsistent = existingSamples.every(hasConsistentCsvColumns)
  if (semicolons > existingCount) {
    // Header punctuation should not replace an otherwise consistent comma/tab table.
    if (!existingConsistent || !existingSamples.every(hasVaryingSemicolons)) {
      return ';'
    }
    if (
      existingDelimiter === '\t' &&
      quotedSemicolonRowsAgree(text, truncated, existingRows.length)
    ) {
      return ';'
    }
    return existingDelimiter
  }

  // Break a header tie only when semicolon, not the existing delimiter, forms consistent columns.
  if (
    existingConsistent ||
    !hasConsistentCsvColumns(sampleCsvDelimiterCounts(text, ';', truncated))
  ) {
    return existingDelimiter
  }
  return ';'
}

function quotedSemicolonRowsAgree(text: string, truncated: boolean, rowCount: number): boolean {
  const quoted = sampleCsvDelimiterCounts(text, '\t', truncated, { semicolonOpensField: true })
  if (
    quoted.length !== rowCount ||
    !hasConsistentCsvColumns(quoted) ||
    hasVaryingSemicolons(quoted)
  ) {
    return false
  }
  // The semicolon reader won't open a quoted field after a tab.
  const rows = sampleCsvDelimiterCounts(text, ';', truncated)
  return rows.length === rowCount && hasConsistentCsvColumns(rows)
}

type CommaOrTabPick = { delimiter: string; records?: CsvSniffRecord[] }

// Header counts pick comma or tab; the winner yields only to a challenger with consistent rows.
function pickCommaOrTab(
  text: string,
  firstRecord: string,
  commas: number,
  tabs: number,
  truncated: boolean
): CommaOrTabPick {
  const headerDelimiter = tabs > commas ? '\t' : ','
  const otherDelimiter = headerDelimiter === '\t' ? ',' : '\t'
  // Tab challenges comma only with a header tab between fields, not edge whitespace.
  if (
    commas === 0 ||
    tabs === 0 ||
    (otherDelimiter === '\t' && !firstRecord.trim().includes('\t'))
  ) {
    return { delimiter: headerDelimiter }
  }
  const headerRecords = sampleCsvDelimiterCounts(text, headerDelimiter, truncated)
  const headerYields =
    tabs === commas ? !hasConsistentCsvColumns(headerRecords) : appearsOnlyInHeader(headerRecords)
  if (!headerYields) {
    return { delimiter: headerDelimiter, records: headerRecords }
  }
  const otherRecords = sampleCsvDelimiterCounts(text, otherDelimiter, truncated)
  return hasConsistentCsvColumns(otherRecords)
    ? { delimiter: otherDelimiter, records: otherRecords }
    : { delimiter: headerDelimiter, records: headerRecords }
}

// Decimal commas (1,25) are cell content, but only when commas do not already form consistent columns.
function delimiterAppearsOnlyInHeader(
  text: string,
  delimiter: string,
  truncated: boolean,
  records: CsvSniffRecord[] | undefined
): boolean {
  const sampled = records ?? sampleCsvDelimiterCounts(text, delimiter, truncated)
  if (delimiter !== ',') {
    return appearsOnlyInHeader(sampled)
  }
  const commasOnlyInHeader = (sample: CsvSniffRecord[]): boolean =>
    appearsOnlyInHeader(sample) ||
    (!truncated && sample.length === 2 && sample[1]?.delimiters === 0)
  return (
    commasOnlyInHeader(sampled) ||
    commasOnlyInHeader(
      sampleCsvDelimiterCounts(text, ',', truncated, { semicolonOpensField: true })
    ) ||
    (!hasConsistentCsvColumns(sampled) &&
      (appearsOnlyInHeader(
        sampleCsvDelimiterCounts(text, ',', truncated, { ignoreDecimalCommas: true })
      ) ||
        appearsOnlyInHeader(
          sampleCsvDelimiterCounts(text, ',', truncated, {
            ignoreDecimalCommas: true,
            semicolonOpensField: true
          })
        )))
  )
}

// True when at least two sampled data rows exist and none of them contains the delimiter.
function appearsOnlyInHeader(records: CsvSniffRecord[]): boolean {
  return records.length > 2 && records.slice(1).every((record) => record.delimiters === 0)
}

function sampleCsvDelimiterCounts(
  text: string,
  delimiter: string,
  truncated: boolean,
  {
    ignoreDecimalCommas = false,
    semicolonOpensField = false
  }: { ignoreDecimalCommas?: boolean; semicolonOpensField?: boolean } = {}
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

  for (let index = 0; index < scanLength && records.length < CSV_SNIFF_RECORDS; index += 1) {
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
    if (
      ch === delimiter &&
      !(
        ignoreDecimalCommas &&
        isAsciiDigit(text.charCodeAt(index - 1)) &&
        isAsciiDigit(text.charCodeAt(index + 1))
      )
    ) {
      delimiters += 1
      fieldIsEmpty = true
    } else {
      fieldIsEmpty = semicolonOpensField && ch === ';'
    }
    if (ch === ';') {
      semicolons += 1
    }
    hasContent ||= !isCsvSniffWhitespace(text.charCodeAt(index))
  }
  // A truncated prefix ends mid-record, so its unterminated tail is not a complete row.
  if (!truncated && records.length < CSV_SNIFF_RECORDS && !inQuotes) {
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

function hasVaryingSemicolons(records: CsvSniffRecord[]): boolean {
  return records.some((record) => record.semicolons !== records[0].semicolons)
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

export function isBlankCsvSniffText(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (
      code !== LINE_FEED_CODE_UNIT &&
      code !== CARRIAGE_RETURN_CODE_UNIT &&
      !isCsvSniffWhitespace(code)
    ) {
      return false
    }
  }
  return true
}

function isAsciiDigit(codeUnit: number): boolean {
  return codeUnit >= 0x30 && codeUnit <= 0x39
}

function countHeaderSeparators(line: string) {
  let tabs = 0
  let semicolons = 0
  let commas = 0
  let open = -1
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '"') {
      if (open !== -1 && line[i + 1] === '"') {
        i += 1
      } else {
        open = open === -1 ? i : -1
      }
    } else if (open === -1) {
      if (ch === '\t') {
        tabs++
      } else if (ch === ';') {
        semicolons++
      } else if (ch === ',') {
        commas++
      }
    }
  }
  return {
    tabs,
    semicolons,
    commas,
    unmatchedMidCellQuote: open > 0 && !/[,;\t]/.test(line[open - 1])
  }
}
