import type { OrchestrationDb } from '../../db/orchestration-db'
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
    const open = dispatch?.status === 'pending' || dispatch?.status === 'dispatched'
    // worker-stop revokes the capability at once, before the stop is proven and settles the Dispatch.
    return open && !dispatch.capability_revoked_at ? 'owed' : 'stale'
  } catch {
    return 'unavailable'
  }
}
