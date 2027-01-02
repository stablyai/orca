import { createHash } from 'node:crypto'
import type Database from '../../../sqlite/sync-database'

/** Public context identity changes without changing the physical journal's ownership/order. */
export function journalContextEpoch(epoch: string, boundary: number): string {
  return boundary > 1
    ? `context-v1:${createHash('sha256')
        .update(JSON.stringify([epoch, boundary]))
        .digest('hex')}`
    : epoch
}

/** Opaque token from stored chat state; changes on /clear, rewind or replacement. */
export function journalConversationToken(
  sessionId: string,
  epoch: string,
  row: Partial<{
    context_boundary: unknown
    queue_clear_operation_id: unknown
    queue_clear_sequence: unknown
  }>
): string {
  const clearOp =
    row.queue_clear_operation_id === null || row.queue_clear_operation_id === undefined
      ? null
      : String(row.queue_clear_operation_id)
  const fields = [
    sessionId,
    journalContextEpoch(epoch, Number(row.context_boundary)),
    clearOp,
    clearOp === null ? null : Number(row.queue_clear_sequence ?? 0)
  ]
  return `conv-v1:${createHash('sha256').update(JSON.stringify(fields)).digest('hex')}`
}

export function readJournalConversationToken(
  db: Database.Database,
  target: { sessionId: string; epoch: string }
): string {
  const head = db
    .prepare(
      'SELECT context_boundary,queue_clear_operation_id,queue_clear_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?'
    )
    .get(target.sessionId, target.epoch)
  if (!head) {
    throw new Error('journal conversation token targets a retired chat epoch')
  }
  return journalConversationToken(target.sessionId, target.epoch, head)
}

export const journalConversationTokenMatches = (
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  expected: string | undefined
): boolean => expected === undefined || readJournalConversationToken(db, target) === expected
