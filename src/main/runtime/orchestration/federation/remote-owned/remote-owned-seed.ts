import type { OrchestrationDb } from '../../db/orchestration-db'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { adoptRemoteAttempt } from '../../db/remote-owned/remote-placements'
import { getOpenRemoteRunLink, type RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import { answeredWorktreeId, stringField } from './remote-owned-answers'

/** A Dispatch the server's answer names (a follow-up it started for the subject) is its; record it
 *  so commands about it route there and it lists under the subject's chat. One the queue recorded
 *  first (an older server's, or a background-wait follow-up) gets what it is missing. */
export function seedNamedRemoteDispatches(
  db: OrchestrationDb,
  subject: { link: RemoteRunLinkRow; dispatchId?: string },
  method: string,
  answer: unknown,
  startRequestId?: string
): void {
  const named: Record<string, unknown> = answer && typeof answer === 'object' ? { ...answer } : {}
  const dispatchId = stringField(named, 'dispatchId')
  const taskId = stringField(named, 'taskId')
  if (!dispatchId || !taskId) {
    return
  }
  const followUpRequestId =
    method === 'orchestration.send' && dispatchId !== subject.dispatchId
      ? startRequestId
      : undefined
  const seen = {
    taskId,
    dispatchId,
    worktreeId: answeredWorktreeId(answer),
    ...(followUpRequestId ? { startRequestId: followUpRequestId } : {})
  }
  const created = runLifecycleWriteTransaction(db.db, 'seed_remote_dispatch', () => {
    const open = getOpenRemoteRunLink(db, subject.link.conversation_id)
    const isNew = open !== undefined && !getRemoteDispatch(db, dispatchId)
    if (open) {
      adoptRemoteAttempt(db, open, { ...seen, earlierDispatchId: subject.dispatchId })
    }
    return isNew
  })
  if (created) {
    db.crewChanges.notify()
  }
}
