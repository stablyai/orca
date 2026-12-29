import { randomUUID } from 'node:crypto'
import { launchTokenHash } from '#shared/agent-hook-listener/transport/agent-hook-spool'
import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { QUESTION_MAIL_SENDER } from '#shared/owner-messages/owner-message'
import type { OrchestrationDb } from '../orchestration-db'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { offerMailAfterCommit } from '../messages/helper-mailbox-hand-back'
import { isEquivalentPaneKey } from '../pane-key-match'

export function questionAnswerMailId(questionId: string): string {
  return `msg_question_answer_${questionId}_${randomUUID()}`
}

export type EndedLaunch = { launchTokenHash: string } | { processIncarnation: string }

export type AnsweredAsker = {
  id: string
  state: string
  read: number
  mail_id: string
  pane_key: string | null
  orca_session_id: string | null
  asker_incarnation: string | null
  asker_launch_hash: string | null
  asker_process: string | null
  asker_host: string | null
}

const ASKER_COLUMNS = `q.id AS id, q.state AS state, q.answer_read_at IS NOT NULL AS read,
    q.answer_mail_id AS mail_id, q.pane_key AS pane_key, q.orca_session_id AS orca_session_id,
    q.asker_incarnation AS asker_incarnation, q.asker_launch_hash AS asker_launch_hash,
    q.asker_process AS asker_process, q.asker_host AS asker_host`

function askersWhere(db: OrchestrationDb, where: string, ...args: string[]): AnsweredAsker[] {
  const rows = db.db
    .prepare(
      `SELECT ${ASKER_COLUMNS} FROM owner_messages q
       WHERE q.kind = 'question' AND q.answer_mail_id IS NOT NULL AND ${where}`
    )
    .all(...args)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ASKER_COLUMNS names every field of AnsweredAsker.
  return rows as AnsweredAsker[]
}

export function readUnreadAnswerAskers(db: OrchestrationDb): AnsweredAsker[] {
  return askersWhere(db, 'q.answer_read_at IS NULL')
}

/** Returns how many questions reopened. */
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

function askersOfLaunch(db: OrchestrationDb, launch: EndedLaunch): AnsweredAsker[] {
  return 'launchTokenHash' in launch
    ? askersWhere(db, 'q.asker_launch_hash = ?', launch.launchTokenHash)
    : askersWhere(
        db,
        'q.asker_incarnation = ? AND q.asker_launch_hash IS NOT NULL',
        launch.processIncarnation
      )
}

/** Read or not: the next agent in its pane has the same handle. Returns how many questions reopened. */
export function withdrawLaunchAnswers(db: OrchestrationDb, launch: EndedLaunch): number {
  const askers = askersOfLaunch(db, launch)
  if (askers.length === 0) {
    return 0
  }
  const reopened = runLifecycleWriteTransaction(db.db, 'withdraw_question_answers', () =>
    retireAnswerMail(db, askers)
  )
  announceReopened(db, reopened)
  return reopened
}

export function withdrawAnswersOfGoneAskers(
  db: OrchestrationDb,
  gone: (asker: AnsweredAsker) => boolean
): number {
  const askers = readUnreadAnswerAskers(db).filter(gone)
  if (askers.length === 0) {
    return 0
  }
  const reopened = runLifecycleWriteTransaction(db.db, 'withdraw_question_answers', () =>
    retireAnswerMail(db, askers)
  )
  announceReopened(db, reopened)
  return reopened
}

/** Inside the write that gives a Run a new coordinator, or none. */
export function withdrawRunAnswersFromOthers(
  db: OrchestrationDb,
  runId: string,
  coordinator: { paneKey: string | null; orcaSessionId: OrcaSessionId | null }
): void {
  const rows = askersWhere(
    db,
    `q.answer_mail_id IN (SELECT id FROM messages WHERE to_handle = ? AND from_handle = ?)`,
    `run:${runId}`,
    QUESTION_MAIL_SENDER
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

/** Inside a settlement: never on to the coordinator or a follow-up. */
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
         AND from_handle = ?
       RETURNING id`
    )
    .all(asker, mailbox, QUESTION_MAIL_SENDER)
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

/** A failure is retried on the next check, never thrown into the reading agent's check. */
export function withdrawOwedQuestionAnswers(db: OrchestrationDb): void {
  const owed = owedWithdrawals.get(db)
  for (const [key, launch] of owed ?? []) {
    if (db.isClosed) {
      return
    }
    try {
      db.ownerQuestionAnswers.withdrawLaunch(launch)
      owed?.delete(key)
    } catch (error) {
      console.warn('[orchestration] failed to withdraw question answers; retrying on check', error)
    }
  }
}

export function takeBackUnreadAnswers(
  db: OrchestrationDb | null | undefined,
  pty: { launchToken?: string | null },
  receipt: { processIncarnation: string } | undefined
): void {
  const tokenHash = launchTokenHash(pty.launchToken ?? undefined)
  const launch: EndedLaunch | null = tokenHash
    ? { launchTokenHash: tokenHash }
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
