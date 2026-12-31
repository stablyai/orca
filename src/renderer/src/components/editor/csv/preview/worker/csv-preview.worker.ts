import {
  CsvByteIndex,
  CSV_MAX_COLUMNS,
  CSV_RECORD_BYTES,
  CSV_PAGE_CELLS
} from '@/lib/editor/csv/csv-byte-index'
import { parseCsv } from '@/lib/editor/csv/csv-parse'
import { CsvPreviewError } from '@/lib/editor/csv/csv-preview-error'
import type {
  CsvWorkerRequest,
  CsvWorkerResponse,
  CsvWorkerValue
} from './csv-preview-worker-protocol'
import { errorMessage } from '#shared/errors/error-message'

const indexes = new Map<number, CsvByteIndex>()

self.onmessage = (event: MessageEvent<CsvWorkerRequest>): void => {
  const { id, command } = event.data
  try {
    let value: CsvWorkerValue = { kind: 'ack' }
    if (command.kind === 'init') {
      indexes.set(command.jobId, new CsvByteIndex(command.delimiter.charCodeAt(0)))
    } else if (command.kind === 'feed') {
      const index = indexes.get(command.jobId)
      if (!index) {
        throw new Error('CSV index is not initialized')
      }
      index.feed(command.bytes)
    } else if (command.kind === 'finish') {
      const index = indexes.get(command.jobId)
      indexes.delete(command.jobId)
      if (!index) {
        throw new Error('CSV index is not initialized')
      }
      value = { kind: 'index', index: index.finish() }
    } else if (command.kind === 'cancel') {
      indexes.delete(command.jobId)
    } else {
      const source = new TextDecoder(command.encoding, { fatal: true, ignoreBOM: true }).decode(
        command.bytes
      )
      value = {
        kind: 'rows',
        rows: parseCsv(source, command.delimiter, {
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
    if ('jobId' in command) {
      indexes.delete(command.jobId)
    }
    const response: CsvWorkerResponse = {
      id,
      ok: false,
      error: errorMessage(error),
      code: error instanceof CsvPreviewError ? error.code : undefined
    }
    self.postMessage(response)
  }
}
