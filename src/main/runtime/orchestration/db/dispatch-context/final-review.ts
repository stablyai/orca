import { parseObjectPayload } from '../../../rpc/methods/orchestration/messaging/message-payload'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'
import type { DispatchContextRow } from '../orchestration-records'
import { HELPER_MAIL_HAND_BACK_SQL } from '../messages/helper-mailbox-hand-back'
import { isSelfCreatedDispatch } from '../dispatch-creator-evaluation'

function refuse(reason: string): never {
  throw new OrchestrationError(
    'review_required',
    `${reason} No completion was sent. Handle feedback in this worker, or report failed if blocked.`,
    { effectsApplied: false }
  )
}

// Resolve the exact accepted report, never a sender-supplied reference to some other review.
function report(db: OrchestrationDb, dispatch: DispatchContextRow, result: string | null) {
  const { messageId, provenance } = parseObjectPayload(result)
  if (provenance !== 'worker_report' || typeof messageId !== 'string') {
    return undefined
  }
  const mail = db.getMessageById(messageId)
  if (!mail || mail.type !== 'worker_done' || mail.run_id !== dispatch.run_id) {
    return undefined
  }
  const payload = parseObjectPayload(mail.payload)
  if (
    payload.dispatchId !== dispatch.id ||
    payload.taskId !== dispatch.task_id ||
    payload.outcome !== 'succeeded'
  ) {
    return undefined
  }
  return { mail, phase: payload.phase }
}

// Inside the same write transaction as worker_done. Throwing rolls back the mail before a parent wake.
export function assertFinalReview(
  db: OrchestrationDb,
  lead: DispatchContextRow,
  options: string,
  result: string
): void {
  if (parseObjectPayload(options).reviewBeforeDone !== true) {
    return
  }
  const phase = report(db, lead, result)?.phase
  const revision =
    typeof phase === 'string' && /^reviewed:([0-9a-f]{40}|[0-9a-f]{64})$/.exec(phase)?.[1]
  if (!revision) {
    refuse('Add --phase reviewed:<full commit or manifest digest> after a passing review.')
  }
  const children = db.db
    .prepare(
      `SELECT id, status FROM dispatch_contexts WHERE creator_dispatch_id = ? AND +run_id = ? ORDER BY rowid DESC`
    )
    .all(lead.id, lead.run_id)
  if (children.some((child) => child.status === 'pending' || child.status === 'dispatched')) {
    refuse('A helper is still active. Wait for its report.')
  }
  const id = children[0]?.id
  const last = typeof id === 'string' ? db.getDispatchContextById(id) : undefined
  if (
    !last ||
    last.status !== 'completed' ||
    last.depth <= lead.depth ||
    isSelfCreatedDispatch(last)
  ) {
    refuse('Start a fresh read-only helper to review the final revision.')
  }
  const review = report(db, last, db.getTask(last.task_id)?.result ?? null)
  if (
    !review ||
    review.mail.to_handle !== `dispatch:${lead.id}` ||
    review.phase !== `review-pass:${revision}` ||
    !review.mail.body?.trim()
  ) {
    refuse(
      'The latest helper did not pass this revision with evidence. Check its findings, fix and review again.'
    )
  }
  const mailbox = `dispatch:${lead.id}`
  if (db.db.prepare(HELPER_MAIL_HAND_BACK_SQL).get(lead.run_id, mailbox)) {
    refuse('Read outstanding helper mail and answer pending questions before reporting.')
  }
  if (
    db.db
      .prepare(
        `SELECT 1 FROM messages WHERE to_handle = ? AND run_id = ? AND type IN ('worker_done', 'dispatch', 'handoff', 'status') AND sequence > ? LIMIT 1`
      )
      .get(mailbox, lead.run_id, review.mail.sequence)
  ) {
    refuse(
      'New work or another result arrived after review. Verify the combined work with a fresh reviewer.'
    )
  }
}
