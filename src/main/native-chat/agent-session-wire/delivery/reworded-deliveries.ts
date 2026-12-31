// Connector messages reworded in Orca while they waited: the turn one starts is no longer its asker's.
// Kept in memory: after a restart no turn is told by its delivery.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'

const MAX_KEPT = 500
const reworded = new Set<string>()

export function noteRewordedDelivery(
  sessionId: string,
  { connectorDelivery }: Pick<AgentJournalMessageItem, 'connectorDelivery'>
): void {
  if (!connectorDelivery) {
    return
  }
  reworded.add(`${sessionId}\0${connectorDelivery.deliveryId}`)
  if (reworded.size > MAX_KEPT) {
    reworded.delete(reworded.values().next().value!)
  }
}

/** Whether a message is an app's request that was reworded in Orca, by its own record. */
export const isRewordedMessage = (
  body: Pick<AgentJournalMessageItem, 'connectorDelivery' | 'typedBy'>
): boolean => body.connectorDelivery !== undefined && body.typedBy !== undefined

export const wasDeliveryReworded = (sessionId: string, deliveryId: string): boolean =>
  reworded.has(`${sessionId}\0${deliveryId}`)
