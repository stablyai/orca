import { agentSessionInstructionsContext } from '../../../runtime/agent-session/records/agent-session-instructions-receipt'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionDeliveryOrder } from '../delivery/structured-agent-session-delivery-order'

type UnrunContext = {
  deps: Pick<StructuredAgentSessionHostDeps, 'turnContext'> & {
    store: Pick<StructuredAgentSessionHostDeps['store'], 'getRecord' | 'updateRecord'>
  }
  deliveryOrder: Pick<StructuredAgentSessionDeliveryOrder, 'reserve'>
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
}

/** Takes back the receipts of sends the agent never ran, unless its conversation is replaced first. */
export function structuredAgentSessionUnrunContext(
  context: UnrunContext,
  sessionId: string
): ((clientMessageIds: readonly string[]) => Promise<void>) | undefined {
  const { store, turnContext } = context.deps
  const unrun = turnContext?.unrun
  const conversation = () => {
    const record = store.getRecord(sessionId)
    return record && agentSessionInstructionsContext(record)
  }
  const original = unrun && conversation()
  if (!original) {
    return undefined
  }
  return async (clientMessageIds) => {
    // Order this correction after any in-flight send, before later plans read its keys.
    const place = context.deliveryOrder.reserve(sessionId)
    try {
      await place.before
      await context.serialize(sessionId, async () => {
        // Sleep can evict the handle without replacing the conversation.
        if (conversation() !== original) {
          return
        }
        for (const id of clientMessageIds) {
          const withdrawn = unrun(sessionId, id)
          if (withdrawn) {
            // Stop may already have released the child. Merge into an existing receipt only.
            await store.updateRecord(sessionId, { kind: 'bot-context-keys', ...withdrawn })
          }
        }
      })
    } finally {
      place.release()
    }
  }
}
