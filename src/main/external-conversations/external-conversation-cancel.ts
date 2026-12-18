import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { currentChat, stopChat } from './external-conversation-chat'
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
  turnIsCurrent: () => boolean = () => true,
  /** When bound to a specific turn, avoid aborting unrelated queued follow-ups and pass hostTurnId. */
  target?: { bound?: boolean; hostTurnId?: string }
): Promise<Delivery> {
  if (signal.aborted) {
    return refused('connectors_disabled')
  }
  // A bound Stop without its host turn identity cannot safely take the conversation-wide path.
  if (target?.bound && !target.hostTurnId) {
    return refused('turn_not_running')
  }
  let headRefused = false
  let settling: Promise<boolean> | null = null
  if (!target?.hostTurnId) {
    const id = conversationId(key)
    settling = seam.chain.cancel(id, 'conversation_cancelled')
    // A queued start links its chat before settling; wait before looking up the chat.
    const settled = settling
      ? await withTimeout<boolean | null>(settling, CANCEL_SETTLE_TIMEOUT_MS, null)
      : false
    if (signal.aborted) {
      return refused('connectors_disabled')
    }
    if (settled === null) {
      return refused('agent_not_reachable')
    }
    headRefused = settled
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
  return stopChat(
    currentChat(host.chat),
    linked.link,
    signal,
    target?.bound || target?.hostTurnId !== undefined
      ? { isCurrent: turnIsCurrent, hostTurnId: target.hostTurnId }
      : undefined
  )
}
