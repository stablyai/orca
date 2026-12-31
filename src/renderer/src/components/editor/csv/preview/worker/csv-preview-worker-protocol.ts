import type { CsvIndex } from '@/lib/editor/csv/csv-byte-index'
import type { CsvPreviewErrorCode } from '@/lib/editor/csv/csv-preview-error'

export type CsvWorkerCommand =
  | { kind: 'init'; jobId: number; delimiter: string }
  | { kind: 'feed'; jobId: number; bytes: Uint8Array<ArrayBuffer> }
  | { kind: 'finish'; jobId: number }
  | { kind: 'cancel'; jobId: number }
  | {
      kind: 'parse'
      bytes: Uint8Array<ArrayBuffer>
      stripBom: boolean
      delimiter: string
      encoding: CsvIndex['encoding']
    }

export type CsvWorkerValue =
  | { kind: 'ack' }
  | { kind: 'index'; index: CsvIndex }
  | { kind: 'rows'; rows: string[][] }
export type CsvWorkerRequest = { id: number; command: CsvWorkerCommand }
export type CsvWorkerResponse = { id: number } & (
  | { ok: true; value: CsvWorkerValue }
  | { ok: false; error: string; code?: CsvPreviewErrorCode }
)
