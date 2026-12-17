import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import {
  callerFor,
  currentChat,
  envelope,
  stopChat,
  type ConversationChat
} from './external-conversation-chat'
import type { ConversationChain } from './external-conversation-chain'
import { findLink } from './external-conversation-links'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationSeamDeps } from './external-conversation-seam'
import {
  conversationId,
  refused,
  type ConversationKey,
  type Delivery
} from './external-conversation-types'

// Refuse rather than claim cancellation when a host operation ignores abort.
export const CANCEL_SETTLE_TIMEOUT_MS = 5_000

export type CancelSeam = Pick<ExternalConversationSeamDeps, 'store'> & {
  chain: ConversationChain
}

/** Cancel queued work before stopping the chat, so nothing queued runs after the Stop. */
export async function cancelConversation(
  host: ExternalConversationHost,
  seam: CancelSeam,
  key: ConversationKey,
  signal: AbortSignal,
  /** A Stop bound to a turn: false once that turn is no longer current. */
  turnIsCurrent: () => boolean = () => true
): Promise<Delivery> {
  if (signal.aborted) {
    return refused('connectors_disabled')
  }
  const id = conversationId(key)
  const settling = seam.chain.cancel(id, 'conversation_cancelled')
  // A queued start links its chat before settling; wait before looking up the chat.
  const headRefused = settling
    ? await withTimeout<boolean | null>(settling, CANCEL_SETTLE_TIMEOUT_MS, null)
    : false
  if (signal.aborted) {
    return refused('connectors_disabled')
  }
  if (headRefused === null) {
    return refused('agent_not_reachable')
  }
  // Settling can outlast the bound turn; a later one is not this Stop's.
  if (!turnIsCurrent()) {
    return refused('turn_not_running')
  }
  const linked = findLink(seam.store, key)
  if (!linked) {
    // Only a refused start proves no unlinked agent needs stopping.
    if (headRefused) {
      return { outcome: 'accepted' }
    }
    if (settling) {
      return refused('agent_not_reachable')
    }
    throw new Error('external_conversation_not_found')
  }
  return stopChat(currentChat(host.chat), linked.link, signal)
}

/** Drops one queued chat message without stopping the conversation's running turn. */
export async function cancelQueuedDelivery(
  host: ExternalConversationHost,
  store: ExternalConversationSeamDeps['store'],
  deliveries: {
    queuedMessageId: (key: ConversationKey, deliveryId: string) => string | undefined
    forgetQueued: (key: ConversationKey, deliveryId: string) => void
  },
  key: ConversationKey,
  deliveryId: string,
  signal?: AbortSignal
): Promise<'dropped' | 'not_queued'> {
  const messageId = deliveries.queuedMessageId(key, deliveryId)
  const linked = messageId ? findLink(store, key) : null
  if (!messageId || !linked) {
    return 'not_queued'
  }
  const res = await cancelQueuedChatMessage(currentChat(host.chat), linked.link, messageId, signal)
  deliveries.forgetQueued(key, deliveryId)
  return res
}

async function cancelQueuedChatMessage(
  chat: ConversationChat | null,
  link: Pick<ExternalConversationLink, 'sessionId'>,
  messageId: string,
  signal?: AbortSignal
): Promise<'dropped' | 'not_queued'> {
  if (!chat?.queuedMessageDelete || signal?.aborted) {
    return 'not_queued'
  }
  const mutation = envelope(chat, link, 'agentSession.queuedMessageDelete', { messageId })
  if (!mutation || signal?.aborted) {
    return 'not_queued'
  }
  try {
    const result = await chat.queuedMessageDelete(callerFor(link), {
      envelope: mutation,
      messageId
    })
    return result.ok && result.value.deleted ? 'dropped' : 'not_queued'
  } catch {
    return 'not_queued'
  }
}
