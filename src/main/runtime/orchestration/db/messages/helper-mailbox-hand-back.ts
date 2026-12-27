import { dropReaderlessRunQuestions } from '../questions/readerless-run-questions'
import type { OrchestrationDb } from '../orchestration-db'
import { noteRoutedMessagesToRunMailbox } from './run-mailbox-audience-cache'

/** Mail a settling helper creator never handled, now owned by its Run's mailbox. */
export type MailHandBack = { mailbox: string; messageIds: string[]; types: string[] }

/** Mailbox ownership is authoritative; payload and sender fields can be absent. Unary + keeps the
 *  planner on the mailbox index, and each candidate's question is looked up by its id, so neither the
 *  Run's mail nor its questions are walked. */
export const HELPER_MAIL_HAND_BACK_SQL = `SELECT id, type FROM messages
  WHERE +run_id = ? AND to_handle = ? AND (
    (read = 0 AND delivery_contract = 'current_delivery'
      AND (type IN ('worker_done', 'escalation', 'status') OR (type = 'question'
        AND NOT EXISTS (SELECT 1 FROM question_threads q WHERE q.message_id = messages.id)
        AND EXISTS (SELECT 1 FROM message_dispatch_provenance p
          JOIN dispatch_contexts h ON h.id = p.dispatch_id
          WHERE p.message_id = messages.id AND h.run_id = messages.run_id
            AND messages.to_handle = 'dispatch:' || h.creator_dispatch_id))))
    OR EXISTS (
      SELECT 1 FROM question_threads q
      WHERE q.message_id = messages.id AND q.run_id = messages.run_id AND q.status = 'pending'))`

/** Return unread reports and plain helper questions to the Run, plus pending asks even if read. */
export function handHelperMailToRun(db: OrchestrationDb, dispatchId: string): void {
  // Every settlement runs this; fetch only the needed Run id.
  const runId = db.db
    .prepare('SELECT run_id FROM dispatch_contexts WHERE id = ?')
    .get(dispatchId)?.run_id
  if (typeof runId !== 'string') {
    return
  }
  // A Dispatch that never started a helper has no helper mail to hand back: skip the mailbox read.
  if (
    !db.db
      .prepare(
        // Unary + keeps the stat-less planner on the creator index; the Run index ties with it.
        'SELECT 1 FROM dispatch_contexts WHERE creator_dispatch_id = ? AND +run_id = ? LIMIT 1'
      )
      .get(dispatchId, runId)
  ) {
    return
  }
  const mailbox = `dispatch:${dispatchId}`
  const rows = db.db.prepare(HELPER_MAIL_HAND_BACK_SQL).all(runId, mailbox)
  if (rows.length === 0) {
    return
  }
  const handBack: MailHandBack = {
    mailbox: `run:${runId}`,
    messageIds: rows.map((row) => String(row.id)),
    types: [...new Set(rows.map((row) => String(row.type)))]
  }
  // Clear old delivery and pointer stamps so the Run can see transferred rows.
  db.db
    .prepare(
      `UPDATE messages
       SET to_handle = ?, read = 0, delivered_at = NULL, pointer_enter_pending = 0,
           pointer_pty_id = NULL, pointer_process_incarnation = NULL
       WHERE id IN (SELECT value FROM json_each(?))`
    )
    .run(handBack.mailbox, JSON.stringify(handBack.messageIds))
  db.mailboxDeliveries.fenceUnacknowledgedMailboxDeliveries(mailbox)
  noteRoutedMessagesToRunMailbox(db, handBack.mailbox, handBack.messageIds)
  dropReaderlessRunQuestions(db, runId)
  db.pendingMailHandBacks.push(handBack)
  if (db.pendingMailHandBacks.length === 1) {
    // Synchronous settlement lets this microtask run after the outermost commit or rollback.
    queueMicrotask(() => {
      for (const pending of db.pendingMailHandBacks.splice(0)) {
        db.mailHandBackListener?.(pending)
      }
    })
  }
}

// Plain questions have no thread. Only a settled ask should suppress a wake.
const NO_CLOSED_THREAD_SQL = `NOT EXISTS (
  SELECT 1 FROM question_threads q WHERE q.message_id = m.id AND q.status <> 'pending')`

// Keep the transferred IDs as the outer loop even if this Run has an indexed unread inbox.
export const COMMITTED_HAND_BACK_TYPES_SQL = `SELECT DISTINCT m.type
  FROM json_each(?1) AS transferred CROSS JOIN messages m ON m.id = transferred.value
  WHERE m.to_handle = ?2 AND m.read = 0 AND m.delivery_contract = 'current_delivery'
    AND (m.type <> 'question' OR ${NO_CLOSED_THREAD_SQL})`

/** The types of handed-back rows the Run still owes attention to, read after the settlement. */
export function committedHandBackTypes(db: OrchestrationDb, handBack: MailHandBack): string[] {
  return db.db
    .prepare(COMMITTED_HAND_BACK_TYPES_SQL)
    .all(JSON.stringify(handBack.messageIds), handBack.mailbox)
    .map((row) => String(row.type))
}

/** The Run mail a helper creator's settlement may have handed back that still owes attention. */
export function handBackReplayTargets(db: OrchestrationDb, dispatchId: string) {
  return db.db
    .prepare(
      `SELECT DISTINCT m.to_handle AS mailbox, m.type FROM dispatch_contexts AS d
       JOIN messages AS m ON m.to_handle = 'run:' || d.run_id
       WHERE d.id = ? AND m.read = 0 AND m.delivery_contract = 'current_delivery'
         AND EXISTS (SELECT 1 FROM dispatch_contexts AS h
           WHERE h.creator_dispatch_id = d.id AND +h.run_id = d.run_id)
         AND (m.type IN ('worker_done', 'escalation', 'status')
           OR (m.type = 'question' AND ${NO_CLOSED_THREAD_SQL}))`
    )
    .all(dispatchId)
    .map((row) => ({ to: String(row.mailbox), type: String(row.type) }))
}
