// An owner's answer mailed to an agent is read only by the agent launch that asked: it never moves to
// another reader, and goes when that launch ends or loses the mailbox. An answer it never read reopens
// its question for the owner.
import { createHash } from 'node:crypto'
import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { ORCHESTRATION_UNBOUND_RUN_ID } from '#shared/orchestration/orchestration-rpc-contract'
import { QUESTION_MAIL_SENDER } from '#shared/owner-messages/owner-message'
import type { OrchestrationDb } from '../orchestration-db'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { offerMailAfterCommit } from '../messages/helper-mailbox-hand-back'
import { isEquivalentPaneKey } from '../pane-key-match'

/** A fresh id per answer: an earlier answer's sends and claims never stand for a later one. */
export function questionAnswerMailId(questionId: string): string {
  return `msg_question_answer_${questionId}_${Date.now().toString(36)}`
}

/** The launch that ended: by its token's hash, else by the process the restored receipt names. */
export type EndedLaunch = { launchTokenHash: string } | { processIncarnation: string }

/** A question whose answer mail is still out, with the agent that asked. */
export type AnsweredAsker = {
  id: string
  state: string
  /** Whether that agent was shown the answer; its mail may have been taken by someone it says nothing to. */
  read: number
  mail_id: string
  pane_key: string | null
  orca_session_id: string | null
  asker_incarnation: string | null
  asker_launch_hash: string | null
  asker_host: string | null
}

const ASKER_SQL = `SELECT q.id AS id, q.state AS state, q.answer_read_at IS NOT NULL AS read,
    q.answer_mail_id AS mail_id,
    q.pane_key AS pane_key, q.orca_session_id AS orca_session_id,
    q.asker_incarnation AS asker_incarnation, q.asker_launch_hash AS asker_launch_hash,
    q.asker_host AS asker_host
  FROM owner_messages q LEFT JOIN messages m ON m.id = q.answer_mail_id`

function askersWhere(db: OrchestrationDb, where: string, ...args: string[]): AnsweredAsker[] {
  const rows = db.db
    .prepare(`${ASKER_SQL} WHERE q.kind = 'question' AND q.answer_mail_id IS NOT NULL AND ${where}`)
    .all(...args)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ASKER_SQL names every field of AnsweredAsker.
  return rows as AnsweredAsker[]
}

/** The askers of every answer still waiting to be read, of a question its agent removed too: that answer
 *  can't be deleted from the archive while it waits. */
export function readUnreadAnswerAskers(db: OrchestrationDb): AnsweredAsker[] {
  return askersWhere(db, 'q.answer_read_at IS NULL')
}

/** Takes each answer's mail out of every mailbox, kept as read so a Delivery that claimed it stays
 *  whole; an unread answer's question, unless its agent removed it, reopens for the owner. Returns how
 *  many reopened. */
function retireAnswerMail(db: OrchestrationDb, rows: readonly AnsweredAsker[]): number {
  const now = Date.now()
  let reopened = 0
  for (const row of rows) {
    db.db
      .prepare(
        `UPDATE messages SET read = 1, pointer_enter_pending = 0, pointer_pty_id = NULL,
           pointer_process_incarnation = NULL, body = ?
         WHERE id = ?`
      )
      .run(`This answer to question ${row.id} was taken back.`, row.mail_id)
    const reopen = !row.read && row.state === 'answered'
    if (reopen) {
      db.db
        .prepare(
          `UPDATE owner_messages
           SET answer_mail_id = NULL, state = 'open', answer_text = NULL, closed_at = NULL,
               closed_by = NULL, updated_at = ?
           WHERE id = ?`
        )
        .run(now, row.id)
      reopened += 1
    } else {
      db.db.prepare('UPDATE owner_messages SET answer_mail_id = NULL WHERE id = ?').run(row.id)
    }
  }
  return reopened
}

function announceReopened(db: OrchestrationDb, reopened: number): void {
  if (reopened > 0) {
    queueMicrotask(() => db.ownerQuestionsReopenedListener?.())
  }
}

/** Takes back every answer to a question the ended launch asked, read or not: the next agent in its pane
 *  has the same handle. Returns how many questions reopened. */
export function withdrawLaunchAnswers(db: OrchestrationDb, launch: EndedLaunch): number {
  // Without its token (an Orca restart forgot it) the launch is told by its terminal process, which only a
  // launched agent's question records together with a token hash.
  const reopened = runLifecycleWriteTransaction(db.db, 'withdraw_question_answers', () =>
    retireAnswerMail(
      db,
      'launchTokenHash' in launch
        ? askersWhere(db, 'q.asker_launch_hash = ?', launch.launchTokenHash)
        : askersWhere(
            db,
            'q.asker_incarnation = ? AND q.asker_launch_hash IS NOT NULL',
            launch.processIncarnation
          )
    )
  )
  announceReopened(db, reopened)
  return reopened
}

/** Withdraws the unread answers of askers `gone` judges to have ended, which Orca missed while it was
 *  down or failed to withdraw. Returns how many questions reopened. */
export function withdrawAnswersOfGoneAskers(
  db: OrchestrationDb,
  gone: (asker: AnsweredAsker) => boolean
): number {
  if (!readUnreadAnswerAskers(db).some(gone)) {
    return 0
  }
  const reopened = runLifecycleWriteTransaction(db.db, 'withdraw_question_answers', () =>
    retireAnswerMail(db, readUnreadAnswerAskers(db).filter(gone))
  )
  announceReopened(db, reopened)
  return reopened
}

/** Inside the write that gives a Run a new coordinator, or none: the Run mailbox's answers to anyone
 *  else go, and so do a pane's answers to an earlier agent there. */
export function withdrawRunAnswersFromOthers(
  db: OrchestrationDb,
  runId: string,
  coordinator: { paneKey: string | null; orcaSessionId: OrcaSessionId | null }
): void {
  const rows = askersWhere(
    db,
    `m.to_handle = ? AND m.from_handle = '${QUESTION_MAIL_SENDER}'`,
    `run:${runId}`
  )
  const others = rows.filter(
    (row) =>
      !(coordinator.orcaSessionId && row.orca_session_id === coordinator.orcaSessionId) &&
      !(
        row.pane_key &&
        coordinator.paneKey &&
        isEquivalentPaneKey(row.pane_key, coordinator.paneKey) &&
        db.askerStillRuns?.(row) !== false
      )
  )
  announceReopened(db, retireAnswerMail(db, others))
}

/** Inside a settlement: a Dispatch's mailbox is finished, so its worker's unread answers move to the
 *  worker's own address, never on to the coordinator or a follow-up. They leave the Run too, or a later
 *  check would route them to the Run's mailbox when the worker once coordinated it. */
export function keepAnswerMailWithAsker(db: OrchestrationDb, dispatchId: string): void {
  const mailbox = `dispatch:${dispatchId}`
  const asker = db.db
    .prepare('SELECT assignee_handle FROM dispatch_contexts WHERE id = ?')
    .get(dispatchId)?.assignee_handle
  if (typeof asker !== 'string') {
    return
  }
  const moved = db.db
    .prepare(
      `UPDATE messages
       SET to_handle = ?, run_id = '${ORCHESTRATION_UNBOUND_RUN_ID}', delivered_at = NULL, pointer_enter_pending = 0,
           pointer_pty_id = NULL, pointer_process_incarnation = NULL
       WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'
         AND from_handle = '${QUESTION_MAIL_SENDER}'
       RETURNING id`
    )
    .all(asker, mailbox)
  if (moved.length > 0) {
    db.mailboxDeliveries.fenceUnacknowledgedMailboxDeliveries(mailbox)
    offerMailAfterCommit(db, {
      mailbox: asker,
      messageIds: moved.map((row) => String(row.id)),
      types: ['status']
    })
  }
}

const owedWithdrawals = new WeakMap<OrchestrationDb, Map<string, EndedLaunch>>()

/** Finishes withdrawals that failed in this run of Orca; after a restart the sweep finds them. A failure
 *  is logged and retried on the next check, never thrown into the reading agent's check. */
export function withdrawOwedQuestionAnswers(db: OrchestrationDb): void {
  const owed = owedWithdrawals.get(db)
  for (const [key, launch] of owed ?? []) {
    try {
      db.ownerQuestionAnswers.withdrawLaunch(launch)
      owed?.delete(key)
    } catch (error) {
      // Runtime teardown can close the database before the last PTY exit is handled.
      if (!(error instanceof Error && error.message.includes('database is not open'))) {
        console.warn(
          '[orchestration] failed to withdraw question answers; retrying on check',
          error
        )
      }
    }
  }
}

/** Runs when a terminal launch ends, on its token, or on its restored receipt's process when Orca no
 *  longer holds the token. */
export function takeBackUnreadAnswers(
  db: OrchestrationDb | null | undefined,
  pty: { launchToken?: string | null },
  receipt: { processIncarnation: string } | undefined
): void {
  const launch: EndedLaunch | null = pty.launchToken
    ? { launchTokenHash: createHash('sha256').update(pty.launchToken).digest('hex') }
    : receipt
      ? { processIncarnation: receipt.processIncarnation }
      : null
  if (!db || !launch) {
    return
  }
  const owed = owedWithdrawals.get(db) ?? new Map<string, EndedLaunch>()
  owedWithdrawals.set(db, owed)
  owed.set(JSON.stringify(launch), launch)
  withdrawOwedQuestionAnswers(db)
}
