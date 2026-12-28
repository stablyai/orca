// A conversation's delivery to a native chat, and which of the chat's turns were deliveries.
import type {
  ConnectorAsker,
  ConnectorTurnOrigin
} from '../../shared/connectors/connector-cloud-contract'
import type { NativeChatAgent } from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { StructuredAgentSessionTargetSelection } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type {
  ExternalConversationBot,
  ExternalConversationLink,
  SlackPlace
} from '../../shared/connectors/external-conversation-link'
import {
  isValidSlackPlace,
  opaqueSlackPlaceFromRef,
  parseSlackPlace
} from '../../shared/connectors/slack-mirror-state'
import {
  chatPaneKey,
  watchChatNews,
  type ChatNews,
  type ConversationChatHost,
  type ConversationSwitchRecord
} from './external-conversation-chat'
import { deliverToChat } from './external-conversation-chat-send'
import { HOST_CLOCK } from './external-conversation-host'
import type { ConnectorMessage, ConversationKey, Delivery } from './external-conversation-types'

export type PendingSwitchCommitHandle = {
  /** Reverts this attempt's pendingAgentSwitch write on known pre-admission refusal. */
  undo: () => void
  /** Releases this attempt's ownership token on settlement without mutating durable state. */
  release: () => void
}

export type ResolvedBotThreadSwitch = {
  selection: StructuredAgentSessionTargetSelection | null
  /** Persists or clears `pendingAgentSwitch` right at admission; returns a rollback/release handle when mutated. */
  commitPending?: () => PendingSwitchCommitHandle | undefined
}

export type BotThreadSwitch = {
  resolve: (record: ConversationSwitchRecord) => ResolvedBotThreadSwitch
}

/** A native chat a conversation links to; chats run only on this host. */
export type LinkableChat = {
  worktreeId: string
  sessionId: string
  agent: NativeChatAgent
  bot?: ExternalConversationBot
  botSwitch?: BotThreadSwitch
  slackPlace?: SlackPlace
  account?: string
}

export function chatLink(key: ConversationKey, chat: LinkableChat): ExternalConversationLink {
  const { sessionId, agent, bot, slackPlace, account } = chat
  const opaqueSlackPlace =
    slackPlace &&
    key.source === 'slack' &&
    parseSlackPlace(key.externalId) === null &&
    isValidSlackPlace(slackPlace)
      ? slackPlace
      : undefined
  return {
    ...key,
    paneKey: chatPaneKey(sessionId),
    sessionId,
    agent,
    ...(bot?.kind === 'bot' ? { agentSwitchFence: 0 } : {}),
    ...(bot ? { bot } : {}),
    ...(account ? { account } : {}),
    ...(opaqueSlackPlace ? { slackPlace: opaqueSlackPlace } : {}),
    createdAt: Date.now()
  }
}

export function linkedChat(worktreeId: string, link: ExternalConversationLink): LinkableChat {
  const { sessionId, agent, bot, slackPlace } = link
  return {
    worktreeId,
    sessionId,
    agent,
    ...(bot ? { bot } : {}),
    ...(slackPlace ? { slackPlace } : {})
  }
}

export class ChatDeliveries {
  // Chats sent a delivery since their last turn ended; that turn is the delivery's, not Orca-typed.
  private readonly delivered = new Set<string>()
  // Chats a delivery is being sent to; their turn may start before the send returns.
  private readonly sending = new Map<string, Set<object>>()
  private readonly generations = new Map<string, object>()
  // Deliveries sent to each chat since its last turn ended that no turn has named, with when each was sent.
  private readonly unstarted = new Map<string, { deliveryId: string; sentAt: number }[]>()
  // Each chat's told turn starts (by their start) that no turn end has followed yet, oldest first.
  private readonly openTurns = new Map<string, number[]>()
  private clearGeneration = 0
  private releaseUnwatched: (() => void) | null = null

  constructor(
    private readonly link: (
      key: ConversationKey,
      chat: LinkableChat,
      text: string,
      asker?: ConnectorAsker
    ) => void,
    private readonly onReplyAdmitted?: (sessionId: string) => (() => void) | undefined
  ) {}

  /** A watch gap leaves no proof these deliveries still belong to the current turn. */
  clear(): void {
    this.clearGeneration += 1
    this.generations.clear()
    this.sending.clear()
    this.delivered.clear()
    this.unstarted.clear()
    this.openTurns.clear()
  }

  /** Monotonic count of watch-gap clears; callers recheck it to spot memory resets during async reads. */
  get clearCount(): number {
    return this.clearGeneration
  }

  /** Read-only per-session delivery generation token. */
  generationOf(sessionId: string): object | undefined {
    return this.generations.get(sessionId)
  }

  /** Read-only: whether any sending, delivered, admitted-unstarted, or open turn exists for `sessionId`. */
  hasActivity(sessionId: string): boolean {
    return (
      this.sending.has(sessionId) ||
      this.delivered.has(sessionId) ||
      this.unstarted.has(sessionId) ||
      this.openTurns.has(sessionId)
    )
  }

  /** Unwatched, a delivered turn keeps its thread until it ends; an end or close no watch hears still ends it. */
  followUnwatched(
    chats: ConversationChatHost | undefined,
    onTurnEnded?: (
      news: Extract<ChatNews, { kind: 'turn-ended' }>,
      origin: ConnectorTurnOrigin
    ) => void
  ): void {
    this.stopFollowing()
    if (!chats) {
      this.clear()
      return
    }
    this.releaseUnwatched = watchChatNews(
      chats,
      (news) => {
        if (news.kind !== 'prompt') {
          const origin = this.origin(news.sessionId, null)
          if (news.kind === 'turn-ended') {
            onTurnEnded?.(news, origin)
          }
        }
      },
      undefined,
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

  /** Read once per ended turn; `turnAt` is its start, null when it was never told. */
  origin(sessionId: string, turnAt: number | null): ConnectorTurnOrigin {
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
    return this.delivered.delete(sessionId) ? 'delivery' : 'local'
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
    this.delivered.add(chat.sessionId)
    try {
      this.link(key, chat, text)
    } catch (error) {
      this.delivered.delete(chat.sessionId)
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
      /** Re-checked before dispatch and before writing/updating the link back. */
      bindingValid?: () => boolean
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
      const undoReply = !delivery.answerAsyncQuestionId
        ? this.onReplyAdmitted?.(chat.sessionId)
        : undefined
      return () => {
        undoReply?.()
        if (sent && current()) {
          this.unadmit(chat.sessionId, sent)
        }
        sent = undefined
      }
    }
    const place = chat.slackPlace ? null : opaqueSlackPlaceFromRef(key, delivery.asker?.messageRef)
    const target = place ? { ...chat, slackPlace: place } : chat
    const outcome = await deliverToChat((await chats?.ensure()) ?? null, chatLink(key, target), {
      ...delivery,
      ...(target.botSwitch ? { resolveSwitch: target.botSwitch.resolve } : {}),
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
    // Only a committed send's turn is the delivery's. Guard post-accept checks so receipt completion is never discarded.
    if (outcome.outcome === 'refused') {
      if (sent) {
        this.unadmit(chat.sessionId, sent)
      }
    } else {
      let canLink = true
      if (delivery.bindingValid) {
        try {
          canLink = delivery.bindingValid()
        } catch (error) {
          canLink = false
          console.warn(
            '[connectors] post-accept binding check failed; preserving accepted receipt',
            { sessionId: chat.sessionId, error }
          )
        }
      }
      if (canLink) {
        // Marked first, so a turn the link joins is the delivery's.
        this.delivered.add(chat.sessionId)
        try {
          this.link(key, target, delivery.asker?.text ?? delivery.text, delivery.asker)
        } catch (error) {
          console.warn(
            '[connectors] post-accept link write-back failed; preserving accepted receipt',
            { sessionId: chat.sessionId, error }
          )
        }
      }
    }
    return outcome
  }
}
