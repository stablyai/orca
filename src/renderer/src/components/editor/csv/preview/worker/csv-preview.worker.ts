import {
  CsvByteIndex,
  CSV_MAX_COLUMNS,
  CSV_RECORD_BYTES,
  CSV_PAGE_CELLS,
  type CsvIndex
} from '@/lib/editor/csv/csv-byte-index'
import { parseCsv } from '@/lib/editor/csv/csv-parse'
import { CsvPreviewError } from '@/lib/editor/csv/csv-preview-error'
import type {
  CsvWorkerRequest,
  CsvWorkerResponse,
  CsvWorkerValue
} from './csv-preview-worker-protocol'
import { errorMessage } from '../../../../../../../shared/errors/error-message'

let index: CsvByteIndex | null = null
let delimiter = ','
let encoding: CsvIndex['encoding'] = 'utf-8'
self.onmessage = (event: MessageEvent<CsvWorkerRequest>): void => {
  const { id, command } = event.data
  try {
    let value: CsvWorkerValue = { kind: 'ack' }
    if (command.kind === 'init') {
      delimiter = command.delimiter
      encoding = 'utf-8'
      index = new CsvByteIndex(delimiter.charCodeAt(0))
    } else if (command.kind === 'feed') {
      if (!index) {
        throw new Error('CSV index is not initialized')
      }
      index.feed(command.bytes)
    } else if (command.kind === 'finish') {
      if (!index) {
        throw new Error('CSV index is not initialized')
      }
      value = { kind: 'index', index: index.finish() }
      encoding = value.index.encoding
      index = null
    } else {
      const source = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(
        command.bytes
      )
      value = {
        kind: 'rows',
        rows: parseCsv(source, delimiter, {
          maxCells: CSV_PAGE_CELLS,
          maxColumns: CSV_MAX_COLUMNS,
          maxRecordLength: CSV_RECORD_BYTES,
          stripBom: command.stripBom
        }).rows
      }
    }
    const response: CsvWorkerResponse = { id, ok: true, value }
    self.postMessage(response)
  } catch (error) {
    const response: CsvWorkerResponse = {
      id,
      ok: false,
      error: errorMessage(error),
      code: error instanceof CsvPreviewError ? error.code : undefined
    }
    self.postMessage(response)
  }
}
