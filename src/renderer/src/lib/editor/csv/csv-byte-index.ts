import { hasUtf16ByteOrderMark } from '#shared/text/byte-order-mark'
import { CsvPreviewError } from './csv-preview-error'

export const CSV_RECORD_BYTES = 1024 * 1024
// A first page can also contain a UTF-16 BOM and a four-byte CRLF.
export const CSV_MAX_PAGE_BYTES = CSV_RECORD_BYTES + 6
export const CSV_MAX_COLUMNS = 4096
const PAGE_ROWS = 256
const PAGE_BYTES = 64 * 1024
export const CSV_PAGE_CELLS = 16 * 1024
const MAX_PAGES = 100_000

export type CsvPageRange = { start: number; end: number; firstRow: number; rowCount: number }
export type CsvIndex = {
  pages: CsvPageRange[]
  rowCount: number
  columnCount: number
  encoding: 'utf-8' | 'utf-16le' | 'utf-16be'
}

/** Scan CSV syntax while retaining file byte offsets for page reads. */
export class CsvByteIndex {
  private encoding: CsvIndex['encoding'] = 'utf-8'
  private codeUnitBytes = 1
  private position = 0
  private rowStart = 0
  private pageStart = 0
  private pageFirstRow = 0
  private pageCells = 0
  private rowCount = 0
  private columns = 1
  private columnCount = 0
  private fieldEmpty = true
  private hasContent = false
  private inQuotes = false
  private pendingQuote = false
  private pendingCR = false
  private prefix: Uint8Array | null = new Uint8Array(4)
  private prefixLength = 0
  private pendingByte: number | undefined
  private pages: CsvPageRange[] = []

  constructor(private readonly delimiter: number) {}

  feed(bytes: Uint8Array): void {
    let start = 0
    if (this.prefix) {
      start = Math.min(this.prefix.length - this.prefixLength, bytes.length)
      this.prefix.set(bytes.subarray(0, start), this.prefixLength)
      this.prefixLength += start
      if (this.prefixLength < this.prefix.length) {
        return
      }
      this.consumePrefix(this.prefix)
    }
    this.scan(bytes, start)
  }

  finish(): CsvIndex {
    if (this.prefix) {
      this.consumePrefix(this.prefix.subarray(0, this.prefixLength))
    }
    if (this.pendingByte !== undefined) {
      throw new CsvPreviewError('binary-data')
    }
    if (this.pendingCR || this.hasContent || this.columns > 1) {
      this.emitRow(this.position, this.position - (this.pendingCR ? this.codeUnitBytes : 0))
    }
    this.checkpoint(this.position)
    return {
      pages: this.pages,
      rowCount: this.rowCount,
      columnCount: this.columnCount,
      encoding: this.encoding
    }
  }

  private consumePrefix(prefix: Uint8Array): void {
    this.prefix = null
    if (hasUtf16ByteOrderMark(prefix)) {
      this.encoding = prefix[0] === 0xff ? 'utf-16le' : 'utf-16be'
      this.codeUnitBytes = 2
      this.rowStart = 2
    } else if (prefix[0] === 0xef && prefix[1] === 0xbb && prefix[2] === 0xbf) {
      this.rowStart = 3
    }
    this.position = this.rowStart
    this.scan(prefix, this.position)
  }

  private scan(bytes: Uint8Array, offset: number): void {
    if (this.codeUnitBytes === 1) {
      for (let i = offset; i < bytes.length; i += 1) {
        this.consume(bytes[i]!, this.position++)
      }
      return
    }
    if (offset === bytes.length) {
      return
    }
    const firstShift = this.encoding === 'utf-16le' ? 0 : 8
    const secondShift = 8 - firstShift
    let i = offset
    if (this.pendingByte !== undefined) {
      this.consume((this.pendingByte << firstShift) | (bytes[i]! << secondShift), this.position)
      this.pendingByte = undefined
      this.position += 2
      i += 1
    }
    for (; i + 1 < bytes.length; i += 2) {
      this.consume((bytes[i]! << firstShift) | (bytes[i + 1]! << secondShift), this.position)
      this.position += 2
    }
    this.pendingByte = bytes[i]
  }

  private checkpoint(end: number): void {
    if (this.rowCount === this.pageFirstRow) {
      return
    }
    if (this.pages.length >= MAX_PAGES) {
      throw new CsvPreviewError('too-many-pages')
    }
    this.pages.push({
      start: this.pageStart,
      end,
      firstRow: this.pageFirstRow,
      rowCount: this.rowCount - this.pageFirstRow
    })
    this.pageStart = end
    this.pageFirstRow = this.rowCount
    this.pageCells = 0
  }

  private emitRow(end: number, contentEnd = end): void {
    if (contentEnd - this.rowStart > CSV_RECORD_BYTES) {
      throw new CsvPreviewError('preview-record-limit')
    }
    if (end - this.pageStart > PAGE_BYTES || this.pageCells + this.columns > CSV_PAGE_CELLS) {
      this.checkpoint(this.rowStart)
    }
    this.rowCount += 1
    this.columnCount = Math.max(this.columnCount, this.columns)
    this.pageCells += this.columns
    if (
      this.rowCount - this.pageFirstRow >= PAGE_ROWS ||
      end - this.pageStart >= PAGE_BYTES ||
      this.pageCells >= CSV_PAGE_CELLS
    ) {
      this.checkpoint(end)
    }
    this.rowStart = end
    this.columns = 1
    this.fieldEmpty = true
    this.hasContent = false
  }

  private consume(codeUnit: number, at: number): void {
    if (this.pendingCR) {
      this.pendingCR = false
      this.emitRow(codeUnit === 10 ? at + this.codeUnitBytes : at, at - this.codeUnitBytes)
      if (codeUnit === 10) {
        return
      }
    }
    const endsRecord = (codeUnit === 13 || codeUnit === 10) && (!this.inQuotes || this.pendingQuote)
    if (at + (endsRecord ? 0 : this.codeUnitBytes) - this.rowStart > CSV_RECORD_BYTES) {
      throw new CsvPreviewError('preview-record-limit')
    }
    if (codeUnit === 0) {
      throw new CsvPreviewError('binary-data')
    }
    if (this.inQuotes && this.pendingQuote) {
      this.pendingQuote = false
      if (codeUnit === 34) {
        this.fieldEmpty = false
        return
      }
      this.inQuotes = false
    }
    if (this.inQuotes) {
      if (codeUnit === 34) {
        this.pendingQuote = true
      } else {
        this.fieldEmpty = false
      }
      return
    }
    if (codeUnit === 34 && this.fieldEmpty) {
      this.inQuotes = true
      this.hasContent = true
      return
    }
    if (codeUnit === this.delimiter) {
      if (++this.columns > CSV_MAX_COLUMNS) {
        throw new CsvPreviewError('preview-column-limit')
      }
      this.fieldEmpty = true
      this.hasContent = true
    } else if (codeUnit === 13) {
      this.pendingCR = true
    } else if (codeUnit === 10) {
      this.emitRow(at + this.codeUnitBytes, at)
    } else {
      this.fieldEmpty = false
      this.hasContent = true
    }
  }
}

export function csvPageForRow(pages: CsvPageRange[], row: number): number {
  let low = 0
  let high = pages.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (pages[mid]!.firstRow <= row) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  return low
}
