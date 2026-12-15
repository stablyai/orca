// An owner's answer mailed to an agent that ended before reading it must not reach the next agent in its pane.
import { createHash } from 'node:crypto'
import type { RuntimeNotifier } from '../../../client/events/runtime-notifier-contract'
import type { OrchestrationDb } from '../orchestration-db'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'

const ANSWER_MAIL_PREFIX = 'msg_question_answer_'

export function questionAnswerMailId(questionId: string): string {
  return `${ANSWER_MAIL_PREFIX}${questionId}`
}

/** Takes back every answer to a question the ended launch asked that it never read, even one the agent has
 *  since removed, and reopens the questions still answered for the owner. Returns the worktrees of the
 *  reopened ones. */
export function withdrawUnreadQuestionAnswers(
  this: OrchestrationDb,
  launchTokenHash: string
): (string | null)[] {
  return runLifecycleWriteTransaction(this.db, 'withdraw_question_answers', () => {
    const unread = this.db
      .prepare(
        `SELECT e.id AS id, e.state AS state, e.worktree_id AS worktree_id
         FROM owner_inbox_entries e
         JOIN messages m ON m.id = '${ANSWER_MAIL_PREFIX}' || e.id
         WHERE e.kind = 'question' AND e.state IN ('answered', 'removed')
           AND e.asker_launch_hash = ? AND m.read = 0`
      )
      .all(launchTokenHash)
    const now = Date.now()
    const worktrees: (string | null)[] = []
    for (const row of unread) {
      this.db.prepare('DELETE FROM messages WHERE id = ?').run(questionAnswerMailId(String(row.id)))
      // A removed question stays removed: only its mail goes.
      if (row.state === 'answered') {
        this.db
          .prepare(
            `UPDATE owner_inbox_entries
             SET state = 'open', answer_text = NULL, closed_at = NULL, closed_by = NULL, updated_at = ?
             WHERE id = ?`
          )
          .run(now, row.id)
        worktrees.push(typeof row.worktree_id === 'string' ? row.worktree_id : null)
      }
    }
    return worktrees
  })
}

/** Runs when a terminal launch ends, on its token; the notifier tells the owner's windows to read again. */
export function takeBackUnreadQuestionAnswers(
  db: OrchestrationDb | null | undefined,
  launchToken: string | null | undefined,
  notifier: Partial<Pick<RuntimeNotifier, 'ownerInboxChanged'>> | null
): void {
  if (!db || !launchToken) {
    return
  }
  try {
    const hash = createHash('sha256').update(launchToken).digest('hex')
    for (const worktreeId of db.withdrawUnreadQuestionAnswers(hash)) {
      notifier?.ownerInboxChanged?.({ worktreeId })
    }
  } catch {
    // Runtime teardown can close the database before the last PTY exit is handled.
  }
}

export type OwnerInboxAnswerWithdrawalMethods = {
  withdrawUnreadQuestionAnswers: typeof withdrawUnreadQuestionAnswers
}
