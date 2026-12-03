import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { ReplyTarget } from './external-conversation-types'
import type { EndedTurnReplies } from './external-conversation-reply-fill'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import { readThreadMute } from './external-conversation-link-writes'

/** Prepare evidence from the running turn's opener and proven steers. The outbox keeps it only
 *  for directed rows until they settle, including across a restart after the cloud call. */
export async function connectorAcknowledgement(
  sessionId: string,
  target: ReplyTarget | null | undefined,
  messageRef?: string
) {
  if (target?.key.source !== 'slack' || !target.bot || target.turnId === null) {
    return undefined
  }
  const host = getStructuredAgentSessionHost()
  const journal = host?.deps.store.connectorReplies()
  const turn = host?.publishedWork(sessionId)?.activeTurn?.item
  if (!host || !journal || !turn) {
    return undefined
  }
  try {
    const reads = await host.journalReads(sessionId)
    const { cursor, stamps } = await reads.turnAttribution(turn.itemId, Number.MAX_SAFE_INTEGER)
    const keys =
      stamps?.flatMap(({ conversation, account, deliveryId, carried }) =>
        conversation.source === 'slack' && conversation.externalId === target.key.externalId
          ? [deliveryId, ...(carried ?? [])].map((id) => ({ account, deliveryId: id }))
          : []
      ) ?? []
    if (!keys.length || host.publishedWork(sessionId)?.activeTurn?.item.itemId !== turn.itemId) {
      return undefined
    }
    return async (delta: 1 | -1) =>
      journal
        .acknowledge({
          sessionId,
          epoch: cursor.epoch,
          keys: [...new Map(keys.map((key) => [JSON.stringify(key), key])).values()],
          ...(messageRef === undefined ? {} : { messageRef }),
          delta
        })
        .catch((error: unknown) => {
          console.warn('[connector] could not save reply acknowledgement', error)
          return false
        })
  } catch (error) {
    console.warn('[connector] could not read reply attribution', error)
    return undefined
  }
}

/** A crash can land after the mute saved and before its acknowledgement joined the outbox. */
export function savedSlackLeave(
  store: ExternalConversationLinkStore,
  externalId: string,
  turn: EndedTurnReplies
): boolean {
  const started = turn.turnStartedAt ?? turn.postsSince
  if (started === undefined) {
    return false
  }
  const thread = readThreadMute(store, { source: 'slack', externalId })
  return typeof thread === 'object' && thread?.muted === true && thread.leaveLine === started
}
