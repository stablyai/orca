// An owner's answer mailed to an agent is read only by the agent launch that asked: it never moves to
// another reader, and goes when that launch ends or loses the mailbox.
import { createHash } from 'node:crypto'
import { QUESTION_MAIL_SENDER } from '../../../../../shared/owner-inbox/owner-inbox-entry'
import type { OrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import type { RuntimeNotifier } from '../../../client/events/runtime-notifier-contract'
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
  worktree_id: string | null
  read: number
  pane_key: string | null
  orca_session_id: string | null
}

const ANSWER_MAIL_SQL = `SELECT e.id AS id, e.state AS state, e.worktree_id AS worktree_id,
    m.read AS read, e.pane_key AS pane_key, e.orca_session_id AS orca_session_id`

/** Deletes each answer's mail; an unread answer's question, unless its agent removed it, reopens for
 *  the owner. Returns the reopened ones' worktrees. */
function deleteAnswerMail(db: OrchestrationDb, rows: AnswerMailRow[]): (string | null)[] {
  const now = Date.now()
  const worktrees: (string | null)[] = []
  for (const row of rows) {
    db.db.prepare('DELETE FROM messages WHERE id = ?').run(questionAnswerMailId(row.id))
    if (!row.read && row.state === 'answered') {
      db.db
        .prepare(
          `UPDATE owner_inbox_entries
           SET state = 'open', answer_text = NULL, closed_at = NULL, closed_by = NULL, updated_at = ?
           WHERE id = ?`
        )
        .run(now, row.id)
      worktrees.push(row.worktree_id)
    }
  }
  return worktrees
}

/** Takes back every answer to a question the ended launch asked, read or not: the next agent in its pane
 *  has the same handle. Returns the worktrees of the reopened questions. */
export function withdrawUnreadQuestionAnswers(
  this: OrchestrationDb,
  launch: EndedLaunch
): (string | null)[] {
  // Without its token (an Orca restart forgot it) the launch is told by its terminal process, which only a
  // launched agent's question records together with a token hash.
  const [asked, key] =
    'launchTokenHash' in launch
      ? ['e.asker_launch_hash = ?', launch.launchTokenHash]
      : ['e.asker_incarnation = ? AND e.asker_launch_hash IS NOT NULL', launch.processIncarnation]
  return runLifecycleWriteTransaction(this.db, 'withdraw_question_answers', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ANSWER_MAIL_SQL names every field of AnswerMailRow.
    const rows = this.db
      .prepare(
        `${ANSWER_MAIL_SQL}
         FROM owner_inbox_entries e
         JOIN messages m ON m.id = '${ANSWER_MAIL_PREFIX}' || e.id
         WHERE e.kind = 'question' AND e.state IN ('answered', 'removed') AND ${asked}`
      )
      .all(key) as AnswerMailRow[]
    return deleteAnswerMail(this, rows)
  })
}

/** Inside the write that gives a Run a new coordinator: the Run mailbox's answers to anyone else go. */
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
       JOIN owner_inbox_entries e ON e.id = substr(m.id, ${ANSWER_MAIL_PREFIX.length + 1})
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
  const worktrees = deleteAnswerMail(db, others)
  if (worktrees.length > 0) {
    queueMicrotask(() => worktrees.forEach((id) => db.questionReopenedListener?.(id)))
  }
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
    db.fenceUnacknowledgedMailboxDeliveries(mailbox)
    offerMailAfterCommit(db, {
      mailbox: asker,
      messageIds: moved.map((row) => String(row.id)),
      types: ['status']
    })
  }
}

const owedWithdrawals = new WeakMap<OrchestrationDb, Map<EndedLaunch, () => void>>()

/** Finishes withdrawals that failed; every check runs it before reading, so a failure cannot leak. */
export function withdrawOwedQuestionAnswers(db: OrchestrationDb): void {
  const owed = owedWithdrawals.get(db)
  for (const [launch, withdraw] of owed ?? []) {
    withdraw()
    owed?.delete(launch)
  }
}

/** Runs when a terminal launch ends, on its token, or on its restored receipt's process when Orca no longer
 *  holds the token; the notifier tells the owner's windows to read again. */
export function takeBackUnreadAnswers(
  db: OrchestrationDb | null | undefined,
  pty: { launchToken?: string | null },
  receipt: { processIncarnation: string } | undefined,
  notifier: Partial<Pick<RuntimeNotifier, 'ownerInboxChanged'>> | null
): void {
  const launch: EndedLaunch | null = pty.launchToken
    ? { launchTokenHash: createHash('sha256').update(pty.launchToken).digest('hex') }
    : receipt
      ? { processIncarnation: receipt.processIncarnation }
      : null
  if (!db || !launch) {
    return
  }
  const owed = owedWithdrawals.get(db) ?? new Map<EndedLaunch, () => void>()
  owedWithdrawals.set(db, owed)
  owed.set(launch, () => {
    for (const worktreeId of db.withdrawUnreadQuestionAnswers(launch)) {
      notifier?.ownerInboxChanged?.({ worktreeId })
    }
  })
  try {
    withdrawOwedQuestionAnswers(db)
  } catch (error) {
    // Runtime teardown can close the database before the last PTY exit is handled.
    if (!(error instanceof Error && error.message.includes('database is not open'))) {
      console.warn('[orchestration] failed to withdraw question answers; retrying on check', error)
    }
  }
}

export type OwnerInboxAnswerWithdrawalMethods = {
  withdrawUnreadQuestionAnswers: typeof withdrawUnreadQuestionAnswers
}
