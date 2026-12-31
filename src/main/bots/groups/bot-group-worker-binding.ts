import { dispatchReportMailbox } from '../../runtime/orchestration/workers/reports/dispatch-report-mailbox'
import { restoredMailNeedsRunningAgent } from '../../runtime/orchestration/mailbox/structured-pointer/restored-mail-admission'
import { structuredSessionOwnedMailboxes } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-target'
import type { BotGroupRuntime } from './bot-group-runtime'
import { retryBotGroupWrite } from './bot-group-write-retry'

export async function recordGroupWorker(
  groups: BotGroupRuntime,
  operationId: string | null,
  dispatchId: string
): Promise<void> {
  if (!operationId) {
    return
  }
  const bound = await retryBotGroupWrite(groups, () => {
    const session = groups.store
      .operationMessage(operationId)
      ?.turns.find((turn) => turn.operationId === operationId)?.sessionId
    if (!session) {
      return
    }
    groups.store.bindWorker(dispatchId, operationId)
    // A report may already have passed its last notification while the binding was busy.
    const { db } = groups
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)
    const owners = dispatch
      ? [dispatchReportMailbox(db, dispatch)]
      : structuredSessionOwnedMailboxes(session, db)
    const mailboxes = owners.filter(
      (handle) =>
        (handle.startsWith('run:') || handle.startsWith('dispatch:')) &&
        db.inbox.getUndeliveredUnreadSequence(handle, {}) !== undefined
    )
    return { session, mailboxes }
  })
  if (bound && groups.ownsDatabase()) {
    groups.changed()
    for (const handle of bound.mailboxes) {
      if (restoredMailNeedsRunningAgent(handle)) {
        groups.runtime.parts.bots.redriveVerifiedGroupMail(bound.session, new Set([handle]))
      } else {
        groups.runtime.parts.mail.deliverPendingMessagesForHandle(handle)
      }
    }
    groups.runtime.parts.mail.notifyMessageArrived(`orca_session_id:${bound.session}`, 'message')
  }
}
