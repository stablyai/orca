import type { OrchestrationDb } from '../orchestration-db'
import { markDeliveryAcknowledged } from '../messages/mailbox-delivery-finalization'

/**
 * Mail a restart cut while its turn held it (handed by `check`, not yet acknowledged): the
 * conversation that resumes already has it, so it is taken there instead of handed again. A second
 * hand-over would leave it unread at the worker's report and start a follow-up that does it twice.
 */
export function takeMailHandedToCutTurn(
  db: OrchestrationDb,
  mailboxHandle: string,
  resumedHandle: string
): void {
  const outstanding = db.mailboxDeliveries.getOutstandingMailboxDelivery(mailboxHandle)
  const delivery = outstanding ? db.mailboxDeliveries.getDeliveryRaw(outstanding.id) : undefined
  if (delivery) {
    markDeliveryAcknowledged(db, delivery, { kind: 'terminal', handle: resumedHandle })
  }
}
