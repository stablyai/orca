import type { OrchestrationDb } from '../orchestration-db'
import { QUESTION_MAIL_SENDER } from '#shared/owner-messages/owner-message'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { potentiallyLiveRemoteAttachmentSql } from '../federation/remote-attachment-liveness'
import { readRemovedWorkWatermark } from '../reset/removed-orchestration-work-read'
import { formerlyOwnedResourceIdSql } from '../worker-terminal/worker-terminal-prior-owner-index'

export const RETENTION_AGE = '-24 hours'
export const BOT_REQUEST_RETENTION_AGE = '-30 days'

const recent = (column: string): string => `julianday(${column}) > julianday('now', ?1)`
const expired = (column: string): string => `julianday(${column}) <= julianday('now', ?1)`

export const RETIRED_TASK_BLOCKER_SQL = `(t.status IN ('pending', 'ready', 'dispatched', 'blocked')
  OR ${recent('t.created_at')} OR ${recent('t.completed_at')})`

const UNRELEASED_WORKER_SQL = `(res.ownership_state IN ('owned', 'transferred')
  AND res.release_state <> 'released')`

export const RETIRED_DISPATCH_BLOCKER_SQL = `(d.status IN ('pending', 'dispatched')
  OR ${recent('d.created_at')} OR ${recent('d.dispatched_at')}
  OR ${recent('d.completed_at')} OR ${recent('d.last_heartbeat_at')}
  OR EXISTS (
    SELECT 1 FROM worker_dispatches w WHERE w.dispatch_id = d.id
      AND (${potentiallyLiveRemoteAttachmentSql('w.state')} OR ${recent('w.updated_at')}))
  OR EXISTS (
    SELECT 1 FROM remote_dispatch_attachments a WHERE a.dispatch_id = d.id
      AND (${potentiallyLiveRemoteAttachmentSql('a.state')} OR ${recent('a.updated_at')}))
  OR EXISTS (
    SELECT 1 FROM worker_terminal_resources res WHERE res.owner_dispatch_id = d.id
      AND (${UNRELEASED_WORKER_SQL}
        OR res.auto_release_at IS NOT NULL OR ${recent('res.updated_at')}))
  OR EXISTS (
    SELECT 1 FROM worker_terminal_resources moved
    WHERE moved.origin_dispatch_id = d.id AND NOT EXISTS (
      -- NOT IN rebuilt the Run's Dispatch list per row: 130 ms for a Run with 675.
      SELECT 1 FROM dispatch_contexts o WHERE o.id = moved.owner_dispatch_id AND o.run_id = d.run_id))
  OR EXISTS (
    SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = d.id
      AND (f.home_auto_release_at IS NOT NULL OR ${recent('f.updated_at')}))
  OR EXISTS (
    SELECT 1 FROM remote_questions q WHERE q.dispatch_id = d.id AND q.status = 'pending')
  OR EXISTS (
    SELECT 1 FROM federation_relay_items i WHERE i.dispatch_id = d.id
      AND (i.acked_at IS NULL OR ${recent('i.acked_at')})))`

export const RETIRED_MESSAGE_BLOCKER_SQL = recent('m.created_at')

export const RETIRED_DELIVERY_BLOCKER_SQL = `(${recent('v.created_at')} OR ${recent('v.acknowledged_at')})`

// Cheap Run-level and small-table checks; large child tables are paged in settled-run-retirement.
export const RETIRED_RUN_SHELL_SQL = `
  r.legacy = 0 AND r.home_database = 'this_database'
  AND ${expired('r.created_at')} AND ${expired('r.updated_at')}
  AND NOT EXISTS (SELECT 1 FROM peer_runs WHERE peer_runs.run_id = r.id)
  AND NOT EXISTS (SELECT 1 FROM legacy_adoptions WHERE legacy_adoptions.adopted_run_id = r.id)
  AND NOT EXISTS (SELECT 1 FROM remote_run_links WHERE remote_run_links.run_id = r.id)
  AND NOT EXISTS (SELECT 1 FROM remote_placements WHERE remote_placements.run_id = r.id)
  AND NOT EXISTS (SELECT 1 FROM remote_dispatches WHERE remote_dispatches.run_id = r.id)
  AND NOT EXISTS (
    SELECT 1 FROM remote_owned_questions WHERE remote_owned_questions.run_id = r.id)
  AND NOT EXISTS (
    SELECT 1 FROM undecided_gone_workers owed
    JOIN worker_presence p ON p.dispatch_id = owed.dispatch_id
    WHERE owed.run_id = r.id AND p.presence = 'gone' AND p.report IS NOT NULL)
  AND NOT EXISTS (
    SELECT 1 FROM tasks t WHERE t.run_id = r.id
      AND t.status IN ('pending', 'ready', 'dispatched', 'blocked'))
  AND NOT EXISTS (
    SELECT 1 FROM question_threads q WHERE q.run_id = r.id
      AND (q.status = 'pending' OR ${recent('q.created_at')} OR ${recent('q.answered_at')}
        OR ${recent('q.closed_at')}))
  -- A question asked directly of a chat keeps its row in the asker's Run and its mail in this one.
  AND NOT EXISTS (
    SELECT 1 FROM question_threads q
    JOIN worker_terminal_resources res ON res.owner_dispatch_id = q.dispatch_id
      -- A new task moves the worker to another Dispatch; its question stays with the old one.
      OR res.id = ${formerlyOwnedResourceIdSql('q.dispatch_id')}
    WHERE q.status = 'pending'
      -- Orca never releases a chat it did not create, so age ends that hold.
      AND (${UNRELEASED_WORKER_SQL} OR (res.ownership_state = 'external'
        AND julianday(q.created_at) > julianday('now', '${BOT_REQUEST_RETENTION_AGE}')))
      AND r.id = (SELECT m.run_id FROM messages m WHERE m.id = q.message_id))
  AND NOT EXISTS (
    SELECT 1 FROM decision_gates g WHERE g.run_id = r.id
      AND (g.status = 'pending' OR ${recent('g.created_at')} OR ${recent('g.resolved_at')}))
  AND NOT EXISTS (
    SELECT 1 FROM messages m
    WHERE m.run_id = r.id AND m.from_handle = '${QUESTION_MAIL_SENDER}'
      AND EXISTS (SELECT 1 FROM owner_messages q
        WHERE q.answer_mail_id = m.id AND q.answer_read_at IS NULL))`

// Bound coordinators and unread mail are checked by the caller, which knows who is still live.
export const RETIRED_RUN_SQL = `
  ${RETIRED_RUN_SHELL_SQL}
  AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.run_id = r.id AND ${RETIRED_TASK_BLOCKER_SQL})
  AND NOT EXISTS (
    SELECT 1 FROM dispatch_contexts d WHERE d.run_id = r.id AND ${RETIRED_DISPATCH_BLOCKER_SQL})
  AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.run_id = r.id AND ${RETIRED_MESSAGE_BLOCKER_SQL})
  AND NOT EXISTS (
    SELECT 1 FROM deliveries v WHERE v.run_id = r.id AND ${RETIRED_DELIVERY_BLOCKER_SQL})`

const dispatchGone = (column: string): string =>
  `NOT EXISTS (SELECT 1 FROM dispatch_contexts WHERE id = ${column})
   AND NOT EXISTS (SELECT 1 FROM remote_dispatch_attachments WHERE dispatch_id = ${column})`

// Pages by rowid so each step examines at most `maxRows` rows, kept or not.
const sweep = (
  table: string,
  predicate: string,
  maxRows: number,
  age = RETENTION_AGE
): { table: string; page: string; remove: string; maxRows: number; age: string } => ({
  table,
  page: `SELECT rowid AS id, (${predicate}) AS doomed FROM ${table}
    WHERE rowid > ?2 ORDER BY rowid LIMIT ?3`,
  remove: `DELETE FROM ${table} WHERE rowid = ?2 AND (${predicate})`,
  maxRows,
  age
})

// Relay cursors continue from their newest row and peer conversations dedupe on theirs: both stay.
const EXPIRED_ROW_SWEEP_SQL = [
  sweep(
    'federation_relay_items',
    `acked_at IS NOT NULL AND ${expired('acked_at')}
     AND EXISTS (
       SELECT 1 FROM federation_relay_items later
       WHERE later.dispatch_id = federation_relay_items.dispatch_id
         AND later.direction = federation_relay_items.direction
         AND later.sequence > federation_relay_items.sequence)
     AND NOT EXISTS (SELECT 1 FROM peer_runs WHERE conversation_id = federation_relay_items.dispatch_id)
     AND NOT EXISTS (
       SELECT 1 FROM peer_mail_conversations
       WHERE conversation_id = federation_relay_items.dispatch_id)`,
    16
  ),
  sweep(
    'worker_terminal_archives',
    // No age: reading it would page through each saved output copy.
    dispatchGone('worker_terminal_archives.dispatch_id'),
    8
  ),
  sweep(
    'worker_terminal_resources',
    `${expired('updated_at')} AND release_state NOT IN ('requested', 'releasing')
     AND auto_release_at IS NULL
     AND ${dispatchGone('worker_terminal_resources.owner_dispatch_id')}
     AND ${dispatchGone('worker_terminal_resources.origin_dispatch_id')}`,
    32
  ),
  sweep(
    'worker_dispatches',
    `${expired('updated_at')} AND NOT ${potentiallyLiveRemoteAttachmentSql('state')}
     AND ${dispatchGone('worker_dispatches.dispatch_id')}`,
    64
  ),
  sweep(
    'removed_orchestration_work',
    `${expired('removed_at')} AND (run_id IS NULL
       OR NOT EXISTS (SELECT 1 FROM runs WHERE id = removed_orchestration_work.run_id))`,
    128
  ),
  // Only prune dropped bot_requests (> 30d); answered/posted/unanswered rows stay so reopened chats keep their cards.
  // One sent to a paired computer has no card, so it goes whatever became of it.
  sweep(
    'bot_requests',
    `${expired('bot_requests.created_at')}
     AND COALESCE(bot_requests.awaiting, 0) = 0
     AND NOT EXISTS (
       SELECT 1 FROM dispatch_contexts d WHERE d.for_message_id = bot_requests.message_id)
     AND NOT EXISTS (
       SELECT 1 FROM open_bot_requests obr WHERE obr.message_id = bot_requests.message_id)
     AND NOT EXISTS (
       SELECT 1 FROM messages m WHERE m.id = bot_requests.message_id AND m.read = 0)
     AND (json_extract(bot_requests.record, '$.peerConversation') IS NOT NULL OR EXISTS (
       SELECT 1 FROM bot_request_outcomes o
       WHERE o.message_id = bot_requests.message_id
         AND o.outcome = 'dropped'
         AND ${expired('o.recorded_at')}))`,
    64,
    BOT_REQUEST_RETENTION_AGE
  ),
  sweep(
    'bot_request_outcomes',
    `${expired('bot_request_outcomes.recorded_at')}
     AND NOT EXISTS (
       SELECT 1 FROM bot_requests r WHERE r.message_id = bot_request_outcomes.message_id)`,
    128,
    BOT_REQUEST_RETENTION_AGE
  ),
  sweep(
    'bot_request_pending_notices',
    `${expired('bot_request_pending_notices.noticed_at')}
     AND (
       NOT EXISTS (
         SELECT 1 FROM bot_requests r WHERE r.message_id = bot_request_pending_notices.message_id)
       OR EXISTS (
         SELECT 1 FROM bot_request_outcomes o
         WHERE o.message_id = bot_request_pending_notices.message_id)
       OR NOT EXISTS (
         SELECT 1 FROM messages m
         WHERE m.id = bot_request_pending_notices.message_id AND m.read = 0)
     )`,
    128,
    BOT_REQUEST_RETENTION_AGE
  )
]

// Run-show reads removed work by Run, so a record left without one is never read.
export function forgetUnownedRemovedWork({ db }: OrchestrationDb, watermark: number): void {
  db.prepare(
    `DELETE FROM removed_orchestration_work
     WHERE seq > ? AND (run_id IS NULL OR NOT EXISTS (SELECT 1 FROM runs WHERE id = run_id))`
  ).run(watermark)
}

/**
 * The Runs among the next `limit` after `afterRunId` in id order that are old enough to retire, and
 * where the next page starts. Only Run-level columns are read; retirement checks the rest per Run,
 * since the full check for 8 large Runs took up to 197 ms cold.
 */
export function listRetiredRunCandidates(
  { db }: OrchestrationDb,
  afterRunId: string,
  limit: number
): { candidates: string[]; next: string | null } {
  const rows = db
    .prepare(
      `SELECT r.id, (r.legacy = 0 AND r.home_database = 'this_database'
         AND ${expired('r.created_at')} AND ${expired('r.updated_at')}) AS candidate
       FROM runs r WHERE r.id > ?2 ORDER BY r.id LIMIT ?3`
    )
    .all(RETENTION_AGE, afterRunId, limit)
  return {
    candidates: rows.flatMap((row) => (row.candidate ? [String(row.id)] : [])),
    next: rows.length < limit ? null : String(rows.at(-1)!.id)
  }
}

export const EXPIRED_ROW_SWEEPS = EXPIRED_ROW_SWEEP_SQL.length

/**
 * Deletes the rows of one sweep's table, among the next `limit` after `afterRowid`, that outlived
 * their Dispatch or were acked long ago. Returns where the next page starts.
 */
export function deleteExpiredOrchestrationRows(
  orchestrationDb: OrchestrationDb,
  sweepIndex: number,
  afterRowid: number,
  limit: number
): number | null {
  const { db } = orchestrationDb
  const { page, remove, maxRows, age } = EXPIRED_ROW_SWEEP_SQL[sweepIndex]!
  const rowsPerStep = Math.min(limit, maxRows)
  const rows = db.prepare(page).all(age, afterRowid, rowsPerStep)
  const next = rows.length < rowsPerStep ? null : Number(rows.at(-1)!.id)
  const doomedIds = rows.flatMap((row) => (row.doomed ? [Number(row.id)] : []))
  if (doomedIds.length === 0) {
    return next
  }
  runLifecycleWriteTransaction(db, 'orchestration_run_retention', () => {
    const watermark = readRemovedWorkWatermark(db)
    const deleteRow = db.prepare(remove)
    for (const id of doomedIds) {
      deleteRow.run(age, id)
    }
    forgetUnownedRemovedWork(orchestrationDb, watermark)
  })
  return next
}
