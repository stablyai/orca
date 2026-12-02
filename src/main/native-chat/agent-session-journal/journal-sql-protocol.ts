import type { JournalWriterCommand } from './journal-writer-command'
import type { JournalWriterCommit } from './journal-writer-changes'
import type { JournalWriterEffect, JournalWriterEffectResult } from './journal-writer-effects'
import type { JournalSqlFailure } from './journal-sql-failure'
import type { JournalSqlMaintenance, JournalSqlMaintenanceResult } from './journal-sql-maintenance'
import type {
  JournalVacuumSnapshotPrepareResult,
  JournalVacuumSnapshotStageRequest
} from './database/journal-domain-vacuum-paths'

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
    | { type: 'vacuum-snapshot-stage'; stage: JournalVacuumSnapshotStageRequest }
    | { type: 'close' }
    /** Mark a chat's already queued writes urgent; no reply. */
    | { type: 'promote'; sessionId: string }
    /** Compressed tool-output writes, applied on receipt so no later write runs before it; no reply. */
    | { type: 'stored-output-writes'; enabled: boolean }
    /** Appended streamed-text writes, applied on receipt so no later write runs before it; no reply. */
    | { type: 'text-tail-writes'; enabled: boolean }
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
  | { type: 'vacuum-snapshot-staged'; id: number; staged: boolean }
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

const VACUUM_BACKFILL_MAINTENANCE_KINDS = new Set([
  'stored-output-compaction',
  'stored-output-commit-prepared',
  'derived-json-cleanup'
])

export type JournalVacuumEligibilityReopen = 'none' | 'write' | 'backfill'

export function isMutatingJournalSqlCommand(command: JournalSqlRequest['command']): boolean {
  if (
    command.type === 'close' ||
    command.type === 'promote' ||
    command.type === 'stored-output-writes' ||
    command.type === 'text-tail-writes' ||
    command.type === 'vacuum-snapshot-prepare' ||
    command.type === 'vacuum-snapshot-stage'
  ) {
    return false
  }
  return !(
    command.type === 'maintenance' &&
    READ_ONLY_JOURNAL_MAINTENANCE_KINDS.has(command.operation.kind)
  )
}

/** Classifies whether a mutation adds rows (`write`) or advances backfill cursors (`backfill`). */
export function journalVacuumEligibilityReopen(
  command: JournalSqlRequest['command']
): JournalVacuumEligibilityReopen {
  if (command.type === 'maintenance') {
    if (VACUUM_BACKFILL_MAINTENANCE_KINDS.has(command.operation.kind)) {
      return 'backfill'
    }
    if (command.operation.kind === 'import-page' || command.operation.kind === 'import-finish') {
      return 'write'
    }
    return 'none'
  }
  return command.type === 'write' ? 'write' : 'none'
}
