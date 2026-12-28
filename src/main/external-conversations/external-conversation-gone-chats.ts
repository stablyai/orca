// A linked chat deleted in Orca: its conversation's link goes, and a cloud that frees threads
// (threads.owner) is told, so the thread's next message starts a new chat.
import { CHAT_GONE_REFUSAL } from '../../shared/connectors/connector-cloud-contract'
import { linkedChat, type LinkableChat } from './external-conversation-chat-delivery'
import type { ExternalConversationHost, UnlinkedConversation } from './external-conversation-host'
import {
  findLink,
  findLinkForSession,
  removeLinkWithStatus,
  type ExternalConversationLinkStore,
  type LinkedConversation,
  type RemoveLinkResult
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
      this.runCleanupSafely(key, () => this.deps.onUnlinked?.(unlinkedOf(key, verified?.link.bot)))
      return refused('agent_not_reachable')
    }
    return this.releaseForSettle(key, verified, expectedSessionId)
      ? delivered
      : refused('agent_not_reachable')
  }

  private runCleanupSafely(key: ConversationKey, action: () => void): void {
    try {
      action()
    } catch (error) {
      console.warn('[connectors] gone-chat unlink cleanup callback failed', { key, error })
    }
  }

  private releaseForSettle(
    key: ConversationKey,
    verified: LinkedConversation | null,
    expectedSessionId?: string
  ): boolean {
    let result: RemoveLinkResult
    try {
      result = removeLinkWithStatus(this.deps.store, key)
    } catch (error) {
      console.warn('[connectors] could not release gone-chat link during settle', {
        key,
        expectedSessionId,
        error
      })
      return false
    }
    if (result.status === 'removed') {
      this.runCleanupSafely(key, () => this.deps.released(result.linked))
      return true
    }
    if (result.status === 'not_found') {
      this.runCleanupSafely(key, () => {
        if (verified) {
          this.deps.released(verified)
        } else {
          this.deps.onUnlinked?.(unlinkedOf(key))
        }
      })
      return true
    }
    if (result.status === 'unchanged') {
      return false
    }
    // `ambiguous`: setter returned, then post-delete read-back threw. Reconcile once before notifying.
    let current: LinkedConversation | null
    try {
      current = findLink(this.deps.store, key)
    } catch (reconcileError) {
      console.warn('[connectors] could not reconcile ambiguous gone-chat removal during settle', {
        key,
        expectedSessionId,
        error: result.error,
        reconcileError
      })
      return false
    }
    if (!current) {
      this.runCleanupSafely(key, () => this.deps.released(result.linked))
      return true
    }
    return false
  }

  /** Drops a conversation's link to its deleted chat. */
  release(key: ConversationKey): void {
    const result = removeLinkWithStatus(this.deps.store, key)
    if (result.status === 'removed') {
      this.runCleanupSafely(key, () => this.deps.released(result.linked))
      return
    }
    if (result.status === 'not_found') {
      this.runCleanupSafely(key, () => this.deps.onUnlinked?.(unlinkedOf(key)))
      return
    }
    if (result.status === 'ambiguous') {
      let current: LinkedConversation | null
      try {
        current = findLink(this.deps.store, key)
      } catch (reconcileError) {
        console.warn('[connectors] could not reconcile ambiguous gone-chat release', {
          key,
          error: result.error,
          reconcileError
        })
        return
      }
      if (!current) {
        this.runCleanupSafely(key, () => this.deps.released(result.linked))
      }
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
