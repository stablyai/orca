import type { JournalWriterCommand } from './journal-writer-command'
import type { JournalWriterCommit } from './journal-writer-changes'
import type { JournalWriterEffect, JournalWriterEffectResult } from './journal-writer-effects'
import type { JournalSqlFailure } from './journal-sql-failure'
import type { JournalSqlMaintenance, JournalSqlMaintenanceResult } from './journal-sql-maintenance'

export type JournalSqlRequest = {
  id: number
  batch?: { sessionId: string; steps: number; bytes: number }
  /** A chat with a send in flight: queued ahead of bulk work, never batched with it. */
  urgent?: true
  command:
    | { type: 'write'; command: JournalWriterCommand }
    | { type: 'effects'; effects: readonly JournalWriterEffect[] }
    | { type: 'maintenance'; operation: JournalSqlMaintenance }
    | { type: 'close' }
    /** Mark a chat's already queued writes urgent; no reply. */
    | { type: 'promote'; sessionId: string }
    /** Compressed tool-output writes, applied on receipt so no later write runs before it; no reply. */
    | { type: 'stored-output-writes'; enabled: boolean }
    /** Appended streamed-text writes, applied on receipt so no later write runs before it; no reply. */
    | { type: 'text-tail-writes'; enabled: boolean }
    /** Admit deferred index builds once the host reaches its serving milestone; no reply. */
    | { type: 'start-deferred-indexes' }
}

/** Where one request's time went inside the writer; `op` is a closed operation-kind word. */
export type JournalSqlTiming = {
  op: string
  /** Requests queued behind this one's drain, including it. */
  depth: number
  waitMs: number
  gateMs: number
  runMs: number
  batch: number
  walFrames: number
  walPinned: boolean
}

export type JournalSqlWriteVolume = {
  rows: number
  /** UTF-8 text and blob bindings of statements that changed rows. */
  boundBytes: number
}

type JournalSqlTimedResponse = (
  | {
      type: 'committed'
      id: number
      commit: JournalWriterCommit
    }
  | {
      type: 'effects'
      id: number
      results: JournalWriterEffectResult[]
    }
  | {
      type: 'maintenance'
      id: number
      result: JournalSqlMaintenanceResult
    }
  | {
      type: 'failed'
      id?: number
      fatal?: boolean
      outcome: 'not-dispatched' | 'rolled-back' | 'indeterminate'
      error: JournalSqlFailure
    }
) & {
  timing?: JournalSqlTiming
  writeVolume?: JournalSqlWriteVolume
}

export type JournalSqlResponse =
  | { type: 'ready'; readOnly: boolean }
  | { type: 'done'; id: number }
  | JournalSqlTimedResponse
