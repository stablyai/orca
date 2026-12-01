import type Database from '../../sqlite/sync-database'

const HISTORY_CHECK_FALLBACK_SCAN_LIMIT = 64

/** O(1) indexed check for whether visible delivered conversation history exists after `clear`. */
export function hasJournalConversationHistorySinceClear(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  clear: number,
  beforeFence: number
): boolean {
  const accepted = db
    .prepare(`SELECT 1 AS found FROM journal_submission_attempts INDEXED BY journal_submission_acceptance
      WHERE session_id=? AND epoch=? AND dispatch_state='accepted'
        AND accepted_sequence IS NOT NULL AND accepted_sequence>? AND dispatch_fence<?
      LIMIT 1`)
    .get(target.sessionId, target.epoch, clear, beforeFence)
  if (accepted) {
    return true
  }
  const prose = db
    .prepare(`SELECT 1 AS found FROM journal_items INDEXED BY journal_items_status_prose
      WHERE session_id=? AND epoch=? AND hidden=0 AND root=1
        AND message_role='assistant' AND command_entry=0 AND assistant_prose=1
        AND sequence>? AND owner_fence<?
      LIMIT 1`)
    .get(target.sessionId, target.epoch, clear, beforeFence)
  if (prose) {
    return true
  }
  // Bounded fallback for imported transcripts without submission attempts or prose rows.
  const recent = db
    .prepare(`SELECT item_id, kind, message_role FROM journal_items INDEXED BY journal_items_visible_position
      WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>? AND owner_fence<?
      ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT ?`)
    .all(target.sessionId, target.epoch, clear, beforeFence, HISTORY_CHECK_FALLBACK_SCAN_LIMIT)
  for (const row of recent) {
    if (row.kind !== 'message') {
      continue
    }
    if (row.message_role === 'assistant') {
      return true
    }
    if (row.message_role === 'user') {
      const attempt = db
        .prepare(`SELECT dispatch_state, queued FROM journal_submission_attempts INDEXED BY journal_submission_item
          WHERE session_id=? AND epoch=? AND item_id=? AND current=1 LIMIT 1`)
        .get(target.sessionId, target.epoch, String(row.item_id))
      if (!attempt || (attempt.dispatch_state === 'accepted' && Number(attempt.queued) === 0)) {
        return true
      }
    }
  }
  return false
}
