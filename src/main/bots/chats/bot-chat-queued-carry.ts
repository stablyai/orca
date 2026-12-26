import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
// A replaced Chat's unsent queued messages move to the new Chat, in order, so they run there next.
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  isUnsettledQueuedMessage,
  type QueuedMessageRow
} from '../../native-chat/agent-session-journal/queued-messages/queued-message-table'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { MoveRunChat } from '../../automations/run-history/run-writer'
import { moveBotRunSends } from '../runs/bot-run-send-follow'

/** Best effort, so the rest of the queue still moves. A failed write leaves the run recorded on the
 *  old Chat: this process still follows it to the new one, but after a restart it reattaches to the
 *  old Chat, where its card is gone, and ends unavailable ('removed'). */
async function carryRun(
  moveRunChat: MoveRunChat,
  card: QueuedMessageRow,
  from: string,
  to: string
): Promise<void> {
  const message = card.body.automationRun
  if (!message) {
    return
  }
  try {
    await moveRunChat({ automationId: message.automation.id, runId: message.runId }, from, to)
  } catch (error) {
    console.warn('[bots] could not record the new Chat of a moved run', error)
  }
}

export type QueuedCarryHost = Pick<StructuredAgentSessionHost, 'conversation' | 'serialize'> & {
  deps: Pick<StructuredAgentSessionHost['deps'], 'agents'> & {
    store: Pick<
      StructuredAgentSessionHost['deps']['store'],
      'getConversation' | 'requireWritableRecord'
    >
  }
}

/** Orchestration mail and tasks stay with the mailbox: open bot requests move in it, not as cards
 *  (carryOpenBotRequests); continuations and conversation commands stay with the old Chat's context. */
const carried = (card: QueuedMessageRow | null): card is QueuedMessageRow =>
  card !== null &&
  isUnsettledQueuedMessage(card) &&
  !card.body.from?.orchestration &&
  !card.body.connectorClaim &&
  !card.body.command

/** A card sends with the choices it was queued with; a Chat on another agent keeps only Plan or
 *  Build, since the old agent's model and effort names mean nothing there. */
function carriedOptions(
  host: QueuedCarryHost,
  card: QueuedMessageRow,
  from: string,
  to: string
): QueuedMessageRow['options'] {
  const agent = host.deps.store.getConversation(to)?.provider
  if (!card.options || !agent) {
    return undefined
  }
  if (agent === host.deps.store.getConversation(from)?.provider) {
    return card.options
  }
  const { interactionMode } = card.options
  return interactionMode &&
    host.deps.agents.definition(agent)?.restingOptions.acceptsKey('interactionMode')
    ? { interactionMode }
    : undefined
}

/** Each card moves inside the old Chat's queue lane, so no edit, Send or delete there lands between
 *  reading it and withdrawing it, and a card someone is editing stays. It is queued in the new Chat
 *  under the same id, with its hold, before it leaves the old one: a crash between leaves a copy in
 *  the old Chat, whose close paused its queue, so nothing runs twice on its own and nothing is lost. */
export async function carryQueuedMessages(
  host: QueuedCarryHost,
  from: string | null,
  to: string,
  moveRunChat: MoveRunChat,
  {
    retryOnFailure = false,
    expectedContext,
    assertDestination
  }: {
    retryOnFailure?: boolean
    expectedContext?: string | null
    assertDestination?: () => void
  } = {}
): Promise<boolean> {
  if (!from || !host.deps.store.getConversation(from)) {
    return false
  }
  let retained = false
  try {
    const source = (await host.conversation(from)).journal.queuedMessages
    const target = (await host.conversation(to)).journal.queuedMessages
    const serialize = (work: () => Promise<void>) =>
      host.serialize(from, () => host.serialize(to, work))
    for (const { messageId } of (await source.list()).filter(carried)) {
      await serialize(async () => {
        assertDestination?.()
        const destination = host.deps.store.getConversation(to)
        if (!destination) {
          throw new Error('bot_home_changed')
        }
        if (
          expectedContext !== undefined &&
          expectedContext !== (destination.providerContextBoundary?.operationId ?? null)
        ) {
          retained = true
          return
        }
        const card = await source.get(messageId)
        if (!carried(card) || (await source.editHeld(messageId))) {
          return
        }
        if (card.body.connectorDelivery) {
          // Its reply is owed from the chat that took it: withdrawn there, its sender is told it
          // stopped, and its next message reaches the new Chat.
          assertDestination?.()
          await source.withdraw([messageId])
          return
        }
        const existing = await target.get(messageId)
        if (existing && existing.fingerprint !== agentSessionSendBodyFingerprint(to, card.body)) {
          retained = true
          return
        }
        const hold = card.state === 'returned' ? QUEUED_MESSAGE_PAUSED_SEND_FAILED : card.holdReason
        const options = carriedOptions(host, card, from, to)
        // No steer: the turn it was meant to join stays in the old Chat, so it runs as its own turn.
        assertDestination?.()
        await target.insert({
          messageId,
          body: card.body,
          ...(options ? { options } : {}),
          ...(hold ? { holdReason: hold } : {}),
          ...(card.followsChatModel ? { followsChatModel: true } : {}),
          ...(card.unattended !== undefined ? { unattended: card.unattended } : {})
        })
        moveBotRunSends(host, card, from, to)
        await carryRun(moveRunChat, card, from, to)
        assertDestination?.()
        await source.withdraw([messageId])
      })
    }
  } catch (error) {
    if (retryOnFailure) {
      throw error
    }
    console.warn('[bots] could not move queued messages to the new Chat', error)
    retained = true
  }
  return retained
}
