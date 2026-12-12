import { createHash, type Hash } from 'node:crypto'
import type SyncDatabase from '../../../sqlite/sync-database'
import { asRecord } from '../../parsing/session-record-fields'
import type { OrcaJournalCaptureResume } from './orca-journal-sqlite-protocol'

const ORCA_JOURNAL_PREFIX_HASH_VERSION = 'orca-journal-prefix-v1'

/** Earliest running root turn or unsettled visible message after the latest /clear. */
export function earliestUnsettledSequence(
  db: SyncDatabase,
  sessionId: string,
  epoch: string,
  floorClause: string,
  floorParams: readonly number[]
): number | null {
  const row = asRecord(
    db
      .prepare(
        `SELECT MIN(sequence) AS min_seq FROM journal_items
         WHERE session_id = ? AND epoch = ? AND hidden = 0
           AND (lifecycle_state IN ('running', 'pending') OR live_work = 1)
           AND root = 1
           AND (
             (kind = 'turn' AND lifecycle_state = 'running')
             OR (kind = 'message' AND message_role IN ('user', 'assistant'))
           )${floorClause}`
      )
      .get(sessionId, epoch, ...floorParams)
  )
  return typeof row?.min_seq === 'number' ? row.min_seq : null
}

export function resolveSettledCaptureBound(
  db: SyncDatabase,
  sessionId: string,
  epoch: string,
  visibleWhere: string,
  floorClause: string,
  floorParams: readonly number[],
  messageCount: number
): { upperSequence: number | null; settledCount: number } {
  const unsettledSeq = earliestUnsettledSequence(db, sessionId, epoch, floorClause, floorParams)
  if (unsettledSeq === null) {
    return { upperSequence: null, settledCount: messageCount }
  }
  const settledRow = asRecord(
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM journal_items
         WHERE ${visibleWhere}${floorClause} AND sequence < ?`
      )
      .get(sessionId, epoch, ...floorParams, unsettledSeq)
  )
  const countBeforeUnsettled = Number(settledRow?.n ?? 0)
  return countBeforeUnsettled > 0
    ? { upperSequence: unsettledSeq - 1, settledCount: countBeforeUnsettled }
    : { upperSequence: null, settledCount: messageCount }
}

export function verifyOrcaJournalPrefixHash(
  db: SyncDatabase,
  sessionId: string,
  epoch: string,
  visibleWhere: string,
  floorClause: string,
  floorParams: readonly number[],
  tailSeqColumn: string,
  contextFloor: number | null,
  resume: OrcaJournalCaptureResume
): Hash | null {
  const prefixRows = db
    .prepare(
      `SELECT item_id, sequence, sequence_index, ordinal, revision${tailSeqColumn}
       FROM journal_items
       WHERE ${visibleWhere}${floorClause} AND sequence <= ?
       ORDER BY sequence ASC, sequence_index ASC, ordinal ASC`
    )
    .all(sessionId, epoch, ...floorParams, resume.afterSequence)
  const hasher = createOrcaJournalPrefixHasher(epoch, contextFloor)
  for (const raw of prefixRows) {
    updateOrcaJournalPrefixHash(hasher, asRecord(raw))
  }
  return hasher.copy().digest('hex') === resume.prefixHash ? hasher : null
}

export function createOrcaJournalPrefixHasher(epoch: string, contextFloor: number | null): Hash {
  return createHash('sha256')
    .update(ORCA_JOURNAL_PREFIX_HASH_VERSION)
    .update('\0')
    .update(epoch)
    .update('\0')
    .update(contextFloor === null ? '' : String(contextFloor))
}

export function updateOrcaJournalPrefixHash(
  hasher: Hash,
  row: Record<string, unknown> | null
): number {
  const itemId = typeof row?.item_id === 'string' ? row.item_id : ''
  const sequence = Number(row?.sequence ?? 0)
  const sequenceIndex = Number(row?.sequence_index ?? 0)
  const ordinal = Number(row?.ordinal ?? 0)
  const effectiveRevision = Math.max(Number(row?.revision ?? 0), Number(row?.tail_seq ?? 0))
  hasher
    .update('\0')
    .update(itemId)
    .update('\0')
    .update(String(sequence))
    .update('\0')
    .update(String(sequenceIndex))
    .update('\0')
    .update(String(ordinal))
    .update('\0')
    .update(String(effectiveRevision))
  return sequence
}
