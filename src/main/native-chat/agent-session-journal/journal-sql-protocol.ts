import type { JournalWriterCommand } from './journal-writer-command'
import type { JournalWriterCommit } from './journal-writer-changes'
import type { JournalWriterEffect, JournalWriterEffectResult } from './journal-writer-effects'
import type { JournalSqlFailure } from './journal-sql-failure'
import type { JournalSqlMaintenance, JournalSqlMaintenanceResult } from './journal-sql-maintenance'
import type { JournalVacuumSnapshotPrepareResult } from './database/journal-domain-vacuum-compaction'
import type { JournalDatabaseFileRevision } from './database/journal-domain-vacuum-manifest'

export type JournalSqlRequest = {
  id: number
  batch?: { sessionId: string; steps: number; bytes: number }
  /** A chat with a send in flight: queued ahead of bulk work, never batched with it. */
  urgent?: true
  command:
    | { type: 'write'; command: JournalWriterCommand }
    | { type: 'effects'; effects: readonly JournalWriterEffect[] }
    | { type: 'maintenance'; operation: JournalSqlMaintenance }
    | { type: 'vacuum-snapshot-prepare' }
    | {
        type: 'vacuum-snapshot-verify'
        commitRevision: number
        fileRevision: JournalDatabaseFileRevision
      }
    | { type: 'close' }
    /** Mark a chat's already queued writes urgent; no reply. */
    | { type: 'promote'; sessionId: string }
    /** Compressed tool-output writes, applied on receipt so no later write runs before it; no reply. */
    | { type: 'stored-output-writes'; enabled: boolean }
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
}

export type JournalSqlResponse =
  | { type: 'ready'; readOnly: boolean }
  | { type: 'committed'; id: number; commit: JournalWriterCommit; timing?: JournalSqlTiming }
  | {
      type: 'effects'
      id: number
      results: JournalWriterEffectResult[]
      timing?: JournalSqlTiming
    }
  | { type: 'done'; id: number }
  | { type: 'vacuum-snapshot-prepared'; id: number; result: JournalVacuumSnapshotPrepareResult }
  | { type: 'vacuum-snapshot-verified'; id: number; valid: boolean }
  | {
      type: 'maintenance'
      id: number
      result: JournalSqlMaintenanceResult
      timing?: JournalSqlTiming
    }
  | {
      type: 'failed'
      id?: number
      fatal?: boolean
      outcome: 'not-dispatched' | 'rolled-back' | 'indeterminate'
      error: JournalSqlFailure
      timing?: JournalSqlTiming
    }

export const READ_ONLY_JOURNAL_MAINTENANCE_KINDS = new Set([
  'projection-state',
  'compaction-state',
  'legacy-retirement-state',
  'vacuum-compaction-state'
])

export function isMutatingJournalSqlCommand(command: JournalSqlRequest['command']): boolean {
  if (
    command.type === 'close' ||
    command.type === 'promote' ||
    command.type === 'stored-output-writes' ||
    command.type === 'vacuum-snapshot-prepare' ||
    command.type === 'vacuum-snapshot-verify'
  ) {
    return false
  }
  return !(
    command.type === 'maintenance' &&
    READ_ONLY_JOURNAL_MAINTENANCE_KINDS.has(command.operation.kind)
  )
}
