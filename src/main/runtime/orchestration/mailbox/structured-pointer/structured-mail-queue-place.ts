import type { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isUnsettledQueuedMessage } from '../../../../native-chat/agent-session-journal/queued-messages/queued-message-table'
import { structuredAgentSessionPayloadFingerprint } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { mintAgentSessionOperationId } from './structured-pointer-operation-id'

type Host = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>

/** A card made again from part of a withdrawn one goes back where that card stood: ahead of the
 *  first card still waiting after it, as a person's later message was. A card already handed over,
 *  already ahead, or a withdrawn card the queue no longer knows, stays put. */
export async function restoreStructuredMailQueuePlace(
  host: Host,
  input: { sessionId: string; operationId: string; replaced: string; callerKey: string }
): Promise<void> {
  const { sessionId, operationId, replaced } = input
  const fence = host.deps.store.getConversation(sessionId)?.currentFence
  if (fence === undefined) {
    return
  }
  const queue = (await host.conversation(sessionId)).journal.queuedMessages
  const old = await queue.get(replaced)
  if (!old) {
    return
  }
  const cards = (await queue.list())
    .filter(isUnsettledQueuedMessage)
    .toSorted((a, b) => a.position - b.position || a.messageId.localeCompare(b.messageId))
  const after = (card: { position: number; messageId: string }) =>
    card.position > old.position ||
    (card.position === old.position && card.messageId > old.messageId)
  const successor = cards.find((card) => card.messageId !== operationId && after(card))
  const moving = cards.findIndex((card) => card.messageId === operationId)
  if (!successor || moving === -1 || moving < cards.indexOf(successor)) {
    return
  }
  const fields = { messageId: operationId, beforeMessageId: successor.messageId }
  await host.queuedMessageMove(
    { callerKey: input.callerKey },
    {
      envelope: {
        sessionId,
        clientOperationId: mintAgentSessionOperationId(Date.now()),
        expectedRuntimeFence: fence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.queuedMessageMove',
          sessionId,
          fields
        })
      },
      ...fields
    }
  )
}
