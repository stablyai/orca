// Carries Weixin DMs into a bot's chat and posts its answers back through the shared reply outbox.
import type { Bot } from '../../shared/bot-types'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { deliverLocalMessage } from '../external-conversations/local-connector-admission'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  parseWeixinConversationExternalId,
  weixinDeliveryId,
  type WeixinRoutedMessage
} from './weixin-addressing'
import type { WeixinProtocolClient } from './weixin-protocol-client'
import { WeixinReplyDrain, weixinReplyAccount, type WeixinReplyProblem } from './weixin-reply-drain'
import type { WeixinStateStore } from './weixin-state-store'

export type WeixinBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: WeixinStateStore
  getClient: (ilinkBotId: string) => WeixinProtocolClient | null
  listAccountIds: () => string[]
  getBotForAccount: (ilinkBotId: string) => Bot | null
  replyJournal?: () => ConnectorReplyJournal | null
  onReplyProblem?: (ilinkBotId: string, problem: WeixinReplyProblem) => void
  onReplyDelivered?: (ilinkBotId: string) => void
  now?: () => number
}

export class WeixinBridge {
  private unwatch: (() => void) | null = null
  private readonly draining = new Map<string, Promise<void>>()

  constructor(private readonly deps: WeixinBridgeDeps) {}

  startWatching(): void {
    const seam = this.unwatch ? null : this.deps.seam()
    if (seam) {
      this.unwatch = seam.watch(this.deps.host(), (event) => {
        void this.handleSeamEvent(event).catch((error: unknown) =>
          console.warn('[weixin-bridge]', error)
        )
      })
    }
  }

  stopWatching(): void {
    this.unwatch?.()
    this.unwatch = null
  }

  async dispatchInbound(routed: WeixinRoutedMessage): Promise<void> {
    const seam = this.deps.seam()
    if (!seam || !this.deps.getClient(routed.account.ilinkBotId)) {
      return
    }
    this.startWatching()
    const { externalId, text, account, bot } = routed
    const key = { source: 'weixin' as const, externalId }
    // The inbound message's own id, which its answers are bound to.
    const deliveryId = weixinDeliveryId(account.ilinkBotId, routed.messageKey)
    // A repeat of a delivery the seam already took starts no turn.
    if (seam.receipts.known(key, deliveryId)) {
      return
    }
    await deliverLocalMessage(
      seam,
      this.deps.host(),
      key,
      deliveryId,
      {
        agent: bot.agent,
        target: { kind: 'bot-chat', botId: bot.id },
        prompt: text,
        asker: {
          userId: routed.senderId,
          role: routed.role,
          place: { kind: 'direct_message', id: 'WeChat' },
          text,
          context: []
        },
        reply: { account: weixinReplyAccount(account.ilinkBotId) }
      },
      // The seam decides from the linked chat, so a retired context never opens another thread.
      false
    )
  }

  async drainReplies(ilinkBotId?: string): Promise<void> {
    const ids = ilinkBotId ? [ilinkBotId] : this.deps.listAccountIds()
    await Promise.all(ids.map((id) => this.drainAccount(id)))
  }

  private drainAccount(ilinkBotId: string): Promise<void> {
    const running = this.draining.get(ilinkBotId)
    if (running) {
      return running
    }
    const run = (async () => {
      try {
        const journal = this.deps.replyJournal?.() ?? null
        const client = this.deps.getClient(ilinkBotId)
        if (!journal || !client) {
          return
        }
        await new WeixinReplyDrain({
          journal,
          ilinkBotId,
          client,
          stateStore: this.deps.stateStore,
          getBot: () => this.deps.getBotForAccount(ilinkBotId),
          ...(this.deps.now ? { now: this.deps.now } : {}),
          onProblem: (problem) => this.deps.onReplyProblem?.(ilinkBotId, problem),
          onDelivered: () => this.deps.onReplyDelivered?.(ilinkBotId)
        }).drain()
      } finally {
        this.draining.delete(ilinkBotId)
      }
    })()
    this.draining.set(ilinkBotId, run)
    return run
  }

  private async handleSeamEvent(event: ConversationEvent | ConversationSnapshot): Promise<void> {
    if (event.kind === 'snapshot' || event.conversation.source !== 'weixin') {
      return
    }
    const target = parseWeixinConversationExternalId(event.conversation.externalId)
    if (!target) {
      return
    }
    if (event.kind === 'turn-ended') {
      await this.drainReplies(target.ilinkBotId)
    }
  }
}
