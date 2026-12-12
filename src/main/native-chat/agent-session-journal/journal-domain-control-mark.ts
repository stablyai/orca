import type Database from '../../sqlite/sync-database'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalWriterCoordinate } from './journal-writer-effects'
import type { JournalAppendResult, JournalStopAcceptance } from './journal-store-contracts'
import type { JournalDomainSubmissionCommit } from './journal-domain-submission-records'
import { appendJournalSqlEvent } from './journal-sql-event-tail'
import { invalidateJournalDomainQueue } from './journal-domain-queue-revision'

type Target = { sessionId: string; epoch: string }

/** Why a restart release left the queue held; the writer's answer is the one that counts. */
export type JournalRestartReleaseRefusal =
  | 'paused'
  | 'editing'
  | 'held'
  | 'order'
  | 'personal'
  | 'loop'

export type JournalRestartRelease = { released: boolean; refusal?: JournalRestartReleaseRefusal }

export type JournalDomainControlValue =
  | AgentJournalCursor
  | JournalStopAcceptance
  | JournalAppendResult
  | JournalRestartRelease
  | number
  | null

/** Coordinates are physical; an empty list means the legacy no-op bound no receipt. */
export type JournalDomainControlCommit = Omit<
  JournalDomainSubmissionCommit<JournalDomainControlValue>,
  'coordinates'
> & { coordinates: JournalWriterCoordinate[] }

/** One event-only head mark; the receipt binds this command's last coordinate. */
export function writeJournalDomainControlMark(
  db: Database.Database,
  target: Target,
  fence: number,
  savedAt: number,
  result: JournalDomainControlCommit,
  /** Returns the cards it changed. */
  write: (sequence: number) => readonly string[] | void
): AgentJournalCursor {
  const sequence = result.cursor.sequence + 1
  const cards = write(sequence) ?? []
  invalidateJournalDomainQueue(db, target, sequence)
  appendJournalSqlEvent(
    db,
    target,
    sequence,
    savedAt,
    { items: [], submissions: [], cards: [...cards] },
    { fence, observedAt: savedAt }
  )
  result.cursor = { epoch: target.epoch, sequence }
  result.coordinates.push({ kind: 'tombstone', epoch: target.epoch, seq: sequence })
  result.inputChanged = true
  return result.cursor
}
