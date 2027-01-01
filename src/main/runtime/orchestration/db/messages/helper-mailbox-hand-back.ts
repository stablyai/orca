import { dropReaderlessRunQuestions } from '../questions/readerless-run-questions'
import type { OrchestrationDb } from '../orchestration-db'
import { currentRunCoordinatorAddressesSql } from '../runs/run-coordinator-orca-session'
import { noteRoutedMessagesToRunMailbox } from './run-mailbox-audience-cache'
import { noteQuestionEdge } from './question-edges'

/** Mail a settling helper creator never handled, now owned by its Run's mailbox. */
export type MailHandBack = { mailbox: string; messageIds: string[]; types: string[] }

// Orca's own notice that a question went unanswered is also from `run:`; it can't continue a worker.
const FROM_COORDINATOR_SQL = `(EXISTS (
  SELECT 1 FROM runs r
  WHERE r.id = messages.run_id AND messages.from_handle IN ${currentRunCoordinatorAddressesSql('r')})
  OR (messages.from_handle = 'run:' || messages.run_id AND EXISTS (
    SELECT 1 FROM question_threads q JOIN messages a ON a.id = q.answer_message_id
    WHERE q.message_id = messages.reply_to AND messages.sequence >= a.sequence)))`

/** Mailbox ownership is authoritative; payload and sender fields can be absent. Unary + keeps the
 *  planner on the mailbox index, and each candidate's question is looked up by its id, so neither the
 *  Run's mail nor its questions are walked. */
export const HELPER_MAIL_HAND_BACK_SQL = `SELECT id, type,
    (SELECT q.taken_by FROM question_threads q
      WHERE q.message_id = messages.id AND q.awaiting = 1) AS question_taker
  FROM messages
  WHERE +run_id = ? AND to_handle = ? AND (
    (read = 0 AND delivery_contract = 'current_delivery'
      AND type IN ('worker_done', 'escalation', 'status')
      AND (type <> 'status' OR ? = 0 OR NOT ${FROM_COORDINATOR_SQL}))
    OR (type = 'question' AND delivery_contract = 'current_delivery'
      AND to_handle = 'dispatch:' || redirected_dispatch_id
      AND (read = 0 OR EXISTS (
        SELECT 1 FROM message_dispatch_provenance p JOIN dispatch_contexts d ON d.id = p.dispatch_id
        WHERE p.message_id = messages.id AND d.status IN ('pending', 'dispatched')
          AND d.capability_revoked_at IS NULL))
      AND NOT EXISTS (SELECT 1 FROM question_threads q WHERE q.message_id = messages.id)
      AND NOT EXISTS (SELECT 1 FROM messages r
        WHERE r.thread_id = coalesce(messages.thread_id, messages.id) AND r.reply_to = messages.id))
    OR EXISTS (
      SELECT 1 FROM question_threads q
      WHERE q.message_id = messages.id AND q.run_id = messages.run_id AND q.status = 'pending'))`

/** Transfer unread reports and unanswered helper questions, including read ones, to the settled creator's Run.
 *  When unread mail continues the creator, its coordinator's messages and answers stay for that. */
export function handHelperMailToRun(
  db: OrchestrationDb,
  dispatchId: string,
  continuesCreator = false
): void {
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
  const rows = db.db
    .prepare(HELPER_MAIL_HAND_BACK_SQL)
    .all(runId, mailbox, continuesCreator ? 1 : 0)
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
  for (const { id, question_taker: taker } of rows) {
    if (typeof id === 'string' && typeof taker === 'string') {
      // The parent worker's hold on this question ends with its Dispatch.
      noteQuestionEdge({ kind: 'coordinator', taker, messageId: id })
    }
  }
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

// Keep the transferred IDs as the outer loop even if this Run has an indexed unread inbox.
const COMMITTED_HAND_BACK_TYPES_SQL = `SELECT DISTINCT m.type
  FROM json_each(?1) AS transferred CROSS JOIN messages m ON m.id = transferred.value
  WHERE m.to_handle = ?2 AND m.read = 0 AND m.delivery_contract = 'current_delivery'
    AND (m.type <> 'question' OR m.redirected_dispatch_id IS NOT NULL OR EXISTS (
      SELECT 1 FROM question_threads q WHERE q.message_id = m.id AND q.status = 'pending'))`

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
           OR (m.type = 'question' AND (m.redirected_dispatch_id = d.id OR
             m.id IN (SELECT message_id FROM question_threads
               WHERE run_id = d.run_id AND status = 'pending'))))`
    )
    .all(dispatchId)
    .map((row) => ({ to: String(row.mailbox), type: String(row.type) }))
}
