import type { OrchestrationDb } from '../../db/orchestration-db'
import { dispatchReadsMail } from '../../db/dispatch-mailbox-selection'
import type { QueuedMessageOwed } from '../../../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'

/** Whether a Dispatch still wants its queued brief run. Nothing sends a brief again, so only a read
 *  fact drops it. */
export function structuredTaskOwed(
  dispatchId: string,
  db: OrchestrationDb | null
): QueuedMessageOwed {
  if (!db) {
    return 'unavailable'
  }
  try {
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)
    return dispatch && dispatchReadsMail(dispatch) ? 'owed' : 'stale'
  } catch {
    return 'unavailable'
  }
}
