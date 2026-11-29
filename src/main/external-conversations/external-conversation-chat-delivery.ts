// A conversation's delivery to a native chat, and which of the chat's turns were deliveries.
import type {
  ConnectorAsker,
  ConnectorTurnOrigin
} from '../../shared/connectors/connector-cloud-contract'
import type { NativeChatAgent } from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import type {
  ExternalConversationBot,
  ExternalConversationLink
} from '../../shared/connectors/external-conversation-link'
import { chatPaneKey, watchChatNews, type ConversationChatHost } from './external-conversation-chat'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { deliverToChat } from './external-conversation-chat-send'
import { DeliveryMarks } from './external-conversation-delivery-custody'
import type { OwedTurnEndSettle } from './external-conversation-chat-turns-deps'
import { HOST_CLOCK } from './external-conversation-host'
import type { ConnectorMessage, ConversationKey, Delivery } from './external-conversation-types'

/** A native chat a conversation links to; chats run only on this host. */
export type LinkableChat = {
  worktreeId: string
  sessionId: string
  agent: NativeChatAgent
  bot?: ExternalConversationBot
}

export function chatLink(key: ConversationKey, chat: LinkableChat): ExternalConversationLink {
  const { sessionId, agent, bot } = chat
  return {
    ...key,
    paneKey: chatPaneKey(sessionId),
    sessionId,
    agent,
    ...(bot ? { bot } : {}),
    createdAt: Date.now()
  }
}

export function linkedChat(worktreeId: string, link: ExternalConversationLink): LinkableChat {
  const { sessionId, agent, bot } = link
  return { worktreeId, sessionId, agent, ...(bot ? { bot } : {}) }
}

export class ChatDeliveries {
  // Chats sent a delivery since their last turn ended: that turn is the delivery's, not Orca-typed.
  private readonly delivered = new DeliveryMarks()
  // Chats a delivery is being sent to; their turn may start before the send returns.
  private readonly sending = new Map<string, Set<object>>()
  private readonly generations = new Map<string, object>()
  // Deliveries sent to each chat since its last turn ended that no turn has named, with when each was sent.
  private readonly unstarted = new Map<string, { deliveryId: string; sentAt: number }[]>()
  // Each chat's told turn starts (by their start) that no turn end has followed yet, oldest first.
  private readonly openTurns = new Map<string, number[]>()
  private releaseUnwatched: (() => void) | null = null

  constructor(
    private readonly link: (
      key: ConversationKey,
      chat: LinkableChat,
      text: string,
      asker?: ConnectorAsker
    ) => void
  ) {}

  /** A watch gap leaves no proof these deliveries still belong to the current turn. */
  clear(): void {
    this.generations.clear()
    this.sending.clear()
    this.delivered.clear()
    this.unstarted.clear()
    this.openTurns.clear()
  }

  /** Unwatched, a delivered turn keeps its thread until it ends; an end or close no watch hears still ends it. */
  followUnwatched(chats: ConversationChatHost | undefined): void {
    this.stopFollowing()
    if (!chats) {
      this.clear()
      return
    }
    this.releaseUnwatched = watchChatNews(
      chats,
      (news) => {
        if (news.kind !== 'prompt') {
          this.origin(news.sessionId, null)
        }
      },
      'external-conversations-unwatched',
      // Unwatched, a held end isn't taken: the watch that comes back hears that turn's end.
      false
    )
  }

  /** A watch hears turn ends again, or the seam is gone. */
  stopFollowing(): void {
    this.releaseUnwatched?.()
    this.releaseUnwatched = null
  }

  /** A delivery the chat just took, waiting for the turn it starts. */
  admit(sessionId: string, deliveryId: string): { deliveryId: string; sentAt: number } {
    const sent = { deliveryId, sentAt: HOST_CLOCK.now() }
    this.unstarted.set(sessionId, [...(this.unstarted.get(sessionId) ?? []), sent])
    return sent
  }

  /** A delivery the chat didn't take after all: no turn is its. */
  private unadmit(sessionId: string, sent: { deliveryId: string; sentAt: number }): void {
    const left = this.unstarted.get(sessionId)?.filter((entry) => entry !== sent)
    if (left?.length) {
      this.unstarted.set(sessionId, left)
    } else {
      this.unstarted.delete(sessionId)
    }
  }

  /** Whether a delivery the chat took waits for a turn to name it. */
  waiting(sessionId: string): boolean {
    return this.unstarted.has(sessionId)
  }

  /** Whether the chat's current or next turn is a delivery's; read without consuming it. */
  pending(sessionId: string): boolean {
    return this.sending.has(sessionId) || this.delivered.has(sessionId)
  }

  /** Settled once every end told with a send owed behind it has read its rows (owedEnd). */
  settling(sessionId: string): Promise<void> | undefined {
    return this.delivered.settling(sessionId)
  }

  /** Read once per ended turn; `turnAt` is its start, null when it was never told. */
  origin(sessionId: string, turnAt: number | null): ConnectorTurnOrigin {
    // One that came during the turn joined it or waits behind it; which, no one can tell.
    this.unstarted.delete(sessionId)
    this.closeTurn(sessionId, turnAt)
    return this.delivered.take(sessionId) ? 'delivery' : 'local'
  }

  /**
   * Read once for an end told with a send owed behind it. The chat's marks may be the owed send's,
   * so this end holds them, and each that lands meanwhile, until its rows are read: no turn after
   * it reads them first. `settle` gives it those its rows name; each other delivery goes back to
   * the next turn. Rows that can't say whom the turn answered (`null`), or a reset first, take and
   * give back nothing. `answered`: its rows answered this conversation.
   */
  owedEnd(sessionId: string, turnAt: number | null): OwedTurnEndSettle {
    this.closeTurn(sessionId, turnAt)
    const settle = this.delivered.hold(sessionId)
    return (own) => {
      const { returned, current } = settle(own)
      if (!own || !current) {
        return { origin: 'local', returned: false }
      }
      // Those its rows name joined it, so no later start may name them.
      const unstarted = (this.unstarted.get(sessionId) ?? []).filter(
        (sent) => !own.deliveryIds.includes(sent.deliveryId)
      )
      if (unstarted.length > 0) {
        this.unstarted.set(sessionId, unstarted)
      } else {
        this.unstarted.delete(sessionId)
      }
      return { origin: own.answered ? 'delivery' : 'local', returned }
    }
  }

  /** A chat's turns run one at a time: an end closes its own start and any before it, or, its start
   *  unknown, the oldest one open. */
  private closeTurn(sessionId: string, turnAt: number | null): void {
    const told = this.openTurns.get(sessionId) ?? []
    const open = turnAt === null ? told.slice(1) : told.filter((at) => at > turnAt)
    if (open.length > 0) {
      this.openTurns.set(sessionId, open)
    } else {
      this.openTurns.delete(sessionId)
    }
  }

  /**
   * The delivery a turn that began at `turnAt` answers: the one sent by then, taken once. None when
   * several were (it answers them all), or the turn began before any (a message joining it).
   */
  started(sessionId: string, turnAt: number): string | undefined {
    // A start seen before the last turn's end (status rows and turn ends arrive apart) can't tell a
    // message that joined that turn from one that started this: it names none.
    const open = this.openTurns.get(sessionId) ?? []
    if (!open.includes(turnAt)) {
      this.openTurns.set(sessionId, [...open, turnAt])
    }
    if (open.some((at) => at !== turnAt)) {
      this.unstarted.delete(sessionId)
      return undefined
    }
    const waiting = this.unstarted.get(sessionId) ?? []
    const sent = waiting.filter((entry) => entry.sentAt <= turnAt)
    const later = waiting.filter((entry) => entry.sentAt > turnAt)
    if (later.length > 0) {
      this.unstarted.set(sessionId, later)
    } else {
      this.unstarted.delete(sessionId)
    }
    return sent.length === 1 ? sent[0]?.deliveryId : undefined
  }

  /** A chat that already took its message elsewhere (an automation run): its turn is the conversation's. */
  adopt(key: ConversationKey, chat: LinkableChat, text: string): void {
    // Marked first, so the running turn the link joins is the conversation's.
    const mark = { deliveryId: null }
    this.delivered.add(chat.sessionId, mark)
    try {
      this.link(key, chat, text)
    } catch (error) {
      this.delivered.remove(chat.sessionId, mark)
      throw error
    }
  }

  /** Linked once the chat takes the message, so a refused one never takes a shared chat's replies. */
  async deliver(
    chats: ConversationChatHost | undefined,
    key: ConversationKey,
    chat: LinkableChat,
    delivery: ConnectorMessage & {
      deliveryId: string
      signal: AbortSignal
      /** Images saved on this machine for the turn to see, beside its words. */
      images?: readonly string[]
    }
  ): Promise<Delivery> {
    // A send starts the chat's agent, so the host is installed for it as any send would.
    const generation = this.generations.get(chat.sessionId) ?? {}
    this.generations.set(chat.sessionId, generation)
    const sending = this.sending.get(chat.sessionId) ?? new Set<object>()
    const attempt = {}
    sending.add(attempt)
    this.sending.set(chat.sessionId, sending)
    const current = () => this.generations.get(chat.sessionId) === generation
    // Listed at admission: the turn it starts may begin before the send returns, and none before.
    let sent: { deliveryId: string; sentAt: number } | undefined
    // The journal message it wrote: how a turn's rows name it.
    let row: string | undefined
    const admitted = (clientMessageId: string) => {
      if (current()) {
        sent = this.admit(chat.sessionId, delivery.deliveryId)
        row = agentJournalSubmissionKey(clientMessageId)
      }
      return () => {
        if (sent && current()) {
          this.unadmit(chat.sessionId, sent)
        }
        sent = undefined
        row = undefined
      }
    }
    const outcome = await deliverToChat((await chats?.ensure()) ?? null, chatLink(key, chat), {
      ...delivery,
      admitted
    }).finally(() => {
      sending.delete(attempt)
      if (this.sending.get(chat.sessionId) === sending && sending.size === 0) {
        this.sending.delete(chat.sessionId)
      }
    })
    if (!current()) {
      return outcome
    }
    // Only a committed send's turn is the delivery's. A bot's title reads what its asker wrote.
    if (outcome.outcome === 'refused') {
      if (sent) {
        this.unadmit(chat.sessionId, sent)
      }
    } else {
      // Marked first, so a turn the link joins is the delivery's.
      this.delivered.add(chat.sessionId, {
        deliveryId: delivery.deliveryId,
        ...(row === undefined ? {} : { row })
      })
      this.link(key, chat, delivery.asker?.text ?? delivery.text, delivery.asker)
    }
    return outcome
  }
}
