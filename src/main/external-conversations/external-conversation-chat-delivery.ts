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
import { deliverToChat } from './external-conversation-chat-send'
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

/** A delivery the chat took, when (`sentAt`); `stamped` when its journal message names it, so a
 *  turn's rows can. `returned`: an end already gave it back, so one that never runs outlives one
 *  more end at most. */
type DeliveryMark = { deliveryId: string | null; sentAt: number; stamped: boolean; returned?: true }

/** The deliveries an ended turn's own rows answered; none listed when they can't say. */
export type EndedTurnRows = () => Promise<{ stamps?: readonly { deliveryId: string }[] }>

export class ChatDeliveries {
  // Chats sent a delivery since their last turn ended; that turn is the delivery's, not Orca-typed.
  private readonly delivered = new Map<string, DeliveryMark[]>()
  // Each chat's end still reading its rows: a mark it hands back after another end (or a gap) is
  // no one's.
  private readonly reading = new Map<string, object>()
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
    this.reading.clear()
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
          this.origin(
            news.sessionId,
            null,
            news.kind === 'turn-ended' ? news.readAttribution : undefined
          )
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

  /**
   * Read once per ended turn; `turnAt` is its start, null when it was never told. Its marks go with
   * it. A stamped delivery sent after that start (or with it unknown) may be a later turn's: when
   * its readable `rows` don't name it (a restored or late end of an older turn), it goes back,
   * unless another end or a watch gap came first.
   */
  origin(sessionId: string, turnAt: number | null, rows?: EndedTurnRows): ConnectorTurnOrigin {
    // One that came during the turn joined it or waits behind it; which, no one can tell.
    this.unstarted.delete(sessionId)
    // A chat's turns run one at a time: this end closes its own start and any before it, or, its
    // start unknown, the oldest one open.
    const told = this.openTurns.get(sessionId) ?? []
    const open = turnAt === null ? told.slice(1) : told.filter((at) => at > turnAt)
    if (open.length > 0) {
      this.openTurns.set(sessionId, open)
    } else {
      this.openTurns.delete(sessionId)
    }
    const marks = this.delivered.get(sessionId)
    this.delivered.delete(sessionId)
    this.reading.delete(sessionId)
    const held =
      marks?.filter(
        (mark) => mark.stamped && !mark.returned && (turnAt === null || mark.sentAt > turnAt)
      ) ?? []
    if (rows && held.length > 0) {
      const read = {}
      this.reading.set(sessionId, read)
      void rows()
        .catch((): Awaited<ReturnType<EndedTurnRows>> => ({}))
        .then(({ stamps }) => {
          if (this.reading.get(sessionId) !== read) {
            return
          }
          this.reading.delete(sessionId)
          if (!stamps) {
            return
          }
          const answered = new Set(stamps.map((stamp) => stamp.deliveryId))
          const back = held
            .filter((mark) => mark.deliveryId && !answered.has(mark.deliveryId))
            .map((mark) => ({ ...mark, returned: true as const }))
          if (back.length > 0) {
            this.delivered.set(sessionId, [...back, ...(this.delivered.get(sessionId) ?? [])])
          }
        })
    }
    return marks ? 'delivery' : 'local'
  }

  private mark(sessionId: string, mark: DeliveryMark): void {
    const marks = this.delivered.get(sessionId)
    if (marks) {
      marks.push(mark)
    } else {
      this.delivered.set(sessionId, [mark])
    }
  }

  private unmark(sessionId: string, mark: DeliveryMark): void {
    const left = this.delivered.get(sessionId)?.filter((each) => each !== mark)
    if (left?.length) {
      this.delivered.set(sessionId, left)
    } else {
      this.delivered.delete(sessionId)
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
    const mark = { deliveryId: null, sentAt: HOST_CLOCK.now(), stamped: false }
    this.mark(chat.sessionId, mark)
    try {
      this.link(key, chat, text)
    } catch (error) {
      this.unmark(chat.sessionId, mark)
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
    const admitted = () => {
      if (current()) {
        sent = this.admit(chat.sessionId, delivery.deliveryId)
      }
      return () => {
        if (sent && current()) {
          this.unadmit(chat.sessionId, sent)
        }
        sent = undefined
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
      // Marked first, so a turn the link joins is the delivery's. Its reply row stamps its message.
      this.mark(chat.sessionId, {
        deliveryId: delivery.deliveryId,
        sentAt: sent?.sentAt ?? HOST_CLOCK.now(),
        stamped: Boolean(delivery.reply)
      })
      this.link(key, chat, delivery.asker?.text ?? delivery.text, delivery.asker)
    }
    return outcome
  }
}
