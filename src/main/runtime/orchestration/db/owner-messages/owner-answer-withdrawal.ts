// An owner's answer mailed to an agent is read only by the agent launch that asked: it never moves to
// another reader, and goes when that launch ends or loses the mailbox. An answer it never read reopens
// its question for the owner.
import { createHash } from 'node:crypto'
import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { QUESTION_MAIL_SENDER } from '#shared/owner-messages/owner-message'
import type { OrchestrationDb } from '../orchestration-db'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { offerMailAfterCommit } from '../messages/helper-mailbox-hand-back'
import { isEquivalentPaneKey } from '../pane-key-match'

const ANSWER_MAIL_PREFIX = 'msg_question_answer_'

export function questionAnswerMailId(questionId: string): string {
  return `${ANSWER_MAIL_PREFIX}${questionId}`
}

/** The launch that ended: by its token's hash, else by the process the restored receipt names. */
export type EndedLaunch = { launchTokenHash: string } | { processIncarnation: string }

type AnswerMailRow = {
  id: string
  state: string
  read: number
  pane_key: string | null
  orca_session_id: string | null
}

const ANSWER_MAIL_SQL = `SELECT q.id AS id, q.state AS state, m.read AS read, q.pane_key AS pane_key,
    q.orca_session_id AS orca_session_id`

/** Deletes each answer's mail; an unread answer's question, unless its agent removed it, reopens for
 *  the owner. Returns how many reopened. */
function deleteAnswerMail(db: OrchestrationDb, rows: AnswerMailRow[]): number {
  const now = Date.now()
  let reopened = 0
  for (const row of rows) {
    db.db.prepare('DELETE FROM messages WHERE id = ?').run(questionAnswerMailId(row.id))
    if (!row.read && row.state === 'answered') {
      db.db
        .prepare(
          `UPDATE owner_messages
           SET state = 'open', answer_text = NULL, closed_at = NULL, closed_by = NULL, updated_at = ?
           WHERE id = ?`
        )
        .run(now, row.id)
      reopened += 1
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
  const [asked, key] =
    'launchTokenHash' in launch
      ? ['q.asker_launch_hash = ?', launch.launchTokenHash]
      : ['q.asker_incarnation = ? AND q.asker_launch_hash IS NOT NULL', launch.processIncarnation]
  const reopened = runLifecycleWriteTransaction(db.db, 'withdraw_question_answers', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ANSWER_MAIL_SQL names every field of AnswerMailRow.
    const rows = db.db
      .prepare(
        `${ANSWER_MAIL_SQL}
         FROM owner_messages q
         JOIN messages m ON m.id = '${ANSWER_MAIL_PREFIX}' || q.id
         WHERE q.kind = 'question' AND q.state IN ('answered', 'removed') AND ${asked}`
      )
      .all(key) as AnswerMailRow[]
    return deleteAnswerMail(db, rows)
  })
  announceReopened(db, reopened)
  return reopened
}

/** Inside the write that gives a Run a new coordinator, or none: the Run mailbox's answers to anyone
 *  else go. */
export function withdrawRunAnswersFromOthers(
  db: OrchestrationDb,
  runId: string,
  coordinator: { paneKey: string | null; orcaSessionId: OrcaSessionId | null }
): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ANSWER_MAIL_SQL names every field of AnswerMailRow.
  const rows = db.db
    .prepare(
      `${ANSWER_MAIL_SQL}
       FROM messages m
       JOIN owner_messages q ON q.id = substr(m.id, ${ANSWER_MAIL_PREFIX.length + 1})
       WHERE m.to_handle = ? AND m.from_handle = '${QUESTION_MAIL_SENDER}'`
    )
    .all(`run:${runId}`) as AnswerMailRow[]
  const others = rows.filter(
    (row) =>
      !(coordinator.orcaSessionId && row.orca_session_id === coordinator.orcaSessionId) &&
      !(
        row.pane_key &&
        coordinator.paneKey &&
        isEquivalentPaneKey(row.pane_key, coordinator.paneKey)
      )
  )
  announceReopened(db, deleteAnswerMail(db, others))
}

/** Inside a settlement: a Dispatch's mailbox is finished, so its worker's unread answers move to the
 *  worker's own address, never on to the coordinator or a follow-up. */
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
       SET to_handle = ?, delivered_at = NULL, pointer_enter_pending = 0,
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

/** Finishes withdrawals that failed; every check runs it before reading, so a failure cannot leak. */
export function withdrawOwedQuestionAnswers(db: OrchestrationDb): void {
  const owed = owedWithdrawals.get(db)
  for (const [key, launch] of owed ?? []) {
    db.ownerQuestionAnswers.withdrawLaunch(launch)
    owed?.delete(key)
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
  try {
    withdrawOwedQuestionAnswers(db)
  } catch (error) {
    // Runtime teardown can close the database before the last PTY exit is handled.
    if (!(error instanceof Error && error.message.includes('database is not open'))) {
      console.warn('[orchestration] failed to withdraw question answers; retrying on check', error)
    }
  }
}
