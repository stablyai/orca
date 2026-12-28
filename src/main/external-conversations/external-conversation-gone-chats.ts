// A linked chat deleted in Orca: its conversation's link goes, and a cloud that frees threads
// (threads.owner) is told, so the thread's next message starts a new chat.
import { CHAT_GONE_REFUSAL } from '../../shared/connectors/connector-cloud-contract'
import { linkedChat, type LinkableChat } from './external-conversation-chat-delivery'
import type { ExternalConversationHost, UnlinkedConversation } from './external-conversation-host'
import {
  findLink,
  findLinkForSession,
  removeLink,
  type ExternalConversationLinkStore,
  type LinkedConversation
} from './external-conversation-links'
import { refused, type ConversationKey, type Delivery } from './external-conversation-types'

/** Builds an unlink notification payload for a dropped or reassigned conversation link. */
export const unlinkedOf = (
  key: ConversationKey,
  bot?: { kind: string; botId: string }
): UnlinkedConversation => ({
  source: key.source,
  externalId: key.externalId,
  ...(bot?.kind === 'bot' ? { botId: bot.botId } : {})
})

/** Returns any bot conversation unlinked when `key` is relinked to `chat` (bot change or session steal). */
export function unlinkedByRelink(
  store: ExternalConversationLinkStore,
  key: ConversationKey,
  chat: Pick<LinkableChat, 'sessionId' | 'bot'>
): UnlinkedConversation[] {
  const out: UnlinkedConversation[] = []
  const prior = findLink(store, key)?.link
  if (prior?.bot?.kind === 'bot' && chat.bot?.botId !== prior.bot.botId) {
    out.push(unlinkedOf(prior, prior.bot))
  }
  const evicted = findLinkForSession(store, chat.sessionId)?.link
  if (
    evicted?.bot?.kind === 'bot' &&
    (evicted.source !== key.source || evicted.externalId !== key.externalId)
  ) {
    out.push(unlinkedOf(evicted, evicted.bot))
  }
  return out
}

export class GoneChats {
  constructor(
    private readonly deps: {
      store: ExternalConversationLinkStore
      /** The cloud frees a thread whose chat is gone (its hello lists threads.owner). */
      freesGoneChats?: () => boolean
      released: (dropped: LinkedConversation) => void
      onUnlinked?: (dropped: UnlinkedConversation) => void
    }
  ) {}

  /** A send's outcome: one to a deleted chat frees its thread where the cloud takes that, and reads
   *  as unreachable to an older cloud, as before. Skips unlinking/notifying if the key moved to another chat. */
  settle(key: ConversationKey, delivered: Delivery, expectedSessionId?: string): Delivery {
    if (delivered.outcome !== 'refused' || delivered.reason !== CHAT_GONE_REFUSAL) {
      return delivered
    }
    let verified: LinkedConversation | null = null
    try {
      verified = findLink(this.deps.store, key)
    } catch (error) {
      console.warn('[connectors] could not verify gone-chat binding before settle', {
        key,
        expectedSessionId,
        error
      })
      return refused('agent_not_reachable')
    }
    if (
      expectedSessionId !== undefined &&
      (!verified || verified.link.sessionId !== expectedSessionId)
    ) {
      return refused('agent_not_reachable')
    }
    if (!this.deps.freesGoneChats?.()) {
      this.deps.onUnlinked?.(unlinkedOf(key, verified?.link.bot))
      return refused('agent_not_reachable')
    }
    try {
      this.release(key)
    } catch (error) {
      console.warn('[connectors] could not release gone-chat link during settle', {
        key,
        expectedSessionId,
        error
      })
      return refused('agent_not_reachable')
    }
    return delivered
  }

  /** Drops a conversation's link to its deleted chat. */
  release(key: ConversationKey): void {
    const dropped = removeLink(this.deps.store, key)
    if (dropped) {
      this.deps.released(dropped)
    } else {
      this.deps.onUnlinked?.(unlinkedOf(key))
    }
  }

  /** The chat linked here to a conversation; 'gone' once that chat was deleted. */
  async linkedChatOf(
    host: Pick<ExternalConversationHost, 'chat'>,
    key: ConversationKey
  ): Promise<LinkableChat | 'gone' | null> {
    const linked = findLink(this.deps.store, key)
    if (!linked) {
      return null
    }
    const chat = await host.chat?.ensure()
    if (chat && !chat.deps.store.getConversation(linked.link.sessionId)) {
      return 'gone'
    }
    return linkedChat(linked.workspace.worktreeId, linked.link)
  }
}
