import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import { restoredMailNeedsRunningAgent } from './restored-mail-admission'
import type { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'

type RetryDelivery = Pick<
  OrchestrationStructuredMailboxPointerDelivery<OrchestrationMessageWaiter>,
  'receiving' | 'handingOver' | 'armRetryNow' | 'deliverRestoredForHandle'
>

/** A person's Retry on mail a chat refused to start for: one more pass now, awaited, for each of
 *  the session's mailboxes still holding retry state. False when nothing was retried: mail held or
 *  the chat detached, restored mail waiting for a running agent, a pass already running (a second
 *  click), or no state left (delivered, read by a check, or forgotten). */
export async function retryStructuredMailNow(
  delivery: RetryDelivery,
  db: OrchestrationDb | null,
  sessionId: string
): Promise<boolean> {
  const handles = (db?.getStructuredMailSendMailboxesForSession(sessionId) ?? []).filter(
    (handle) =>
      delivery.receiving(handle) === sessionId &&
      !delivery.handingOver(handle) &&
      !restoredMailNeedsRunningAgent(handle) &&
      delivery.armRetryNow(handle, sessionId)
  )
  // Settles and passes again as a restored-mail redrive does, then waits for the pass.
  await Promise.all(handles.map((handle) => delivery.deliverRestoredForHandle(handle)))
  return handles.length > 0
}
