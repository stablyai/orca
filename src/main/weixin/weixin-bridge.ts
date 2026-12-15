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
  /** Test seam: how long a drain that left rows owed waits before trying them again. */
  retryDelayMs?: number
  now?: () => number
}

const RETRY_MIN_MS = 5_000
const RETRY_MAX_MS = 5 * 60_000

export class WeixinBridge {
  private unwatch: (() => void) | null = null
  private readonly draining = new Map<string, Promise<void>>()
  /** A wake that arrives mid-drain: the page that run read predates its rows. */
  private readonly drainAgain = new Set<string>()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly retryDelays = new Map<string, number>()
  /** No watches: a stopped host arms nothing, whatever a run still in flight finds. */
  private stopped = false

  constructor(private readonly deps: WeixinBridgeDeps) {}

  startWatching(): void {
    this.stopped = false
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
    this.stopped = true
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer)
    }
    this.retryTimers.clear()
    this.retryDelays.clear()
    this.drainAgain.clear()
  }

  /** A leaving account keeps no retry chain: its client is gone, so nothing it owed is postable. */
  stopAccount(ilinkBotId: string): void {
    this.clearRetry(ilinkBotId)
    this.retryDelays.delete(ilinkBotId)
    this.drainAgain.delete(ilinkBotId)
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
    if (this.stopped) {
      return
    }
    const ids = ilinkBotId ? [ilinkBotId] : this.deps.listAccountIds()
    await Promise.all(ids.map((id) => this.drainAccount(id)))
  }

  private drainAccount(ilinkBotId: string): Promise<void> {
    const running = this.draining.get(ilinkBotId)
    if (running) {
      this.drainAgain.add(ilinkBotId)
      return running
    }
    const run = (async () => {
      try {
        do {
          this.drainAgain.delete(ilinkBotId)
          await this.drainOnce(ilinkBotId)
          // A pending retry timer is this account's own deadline; it drains when it fires.
        } while (this.drainAgain.has(ilinkBotId) && !this.retryTimers.has(ilinkBotId))
      } finally {
        // In the same step as the last check, so a wake after it starts a run of its own.
        this.draining.delete(ilinkBotId)
        this.drainAgain.delete(ilinkBotId)
      }
    })()
    this.draining.set(ilinkBotId, run)
    return run
  }

  /** One run; rows it could not post stay owed and this account retries them on a timer. */
  private async drainOnce(ilinkBotId: string): Promise<void> {
    const journal = this.deps.replyJournal?.() ?? null
    const client = this.deps.getClient(ilinkBotId)
    if (!journal || !client) {
      console.warn('[weixin-bridge] reply drain skipped: nothing to post with', {
        ilinkBotId,
        hasJournal: journal !== null,
        hasClient: client !== null
      })
      return
    }
    // This wake names rows a pending retry would wait for: post them now, keeping its backoff step.
    this.clearRetry(ilinkBotId)
    const drained = await new WeixinReplyDrain({
      journal,
      ilinkBotId,
      client,
      stateStore: this.deps.stateStore,
      getBot: () => this.deps.getBotForAccount(ilinkBotId),
      ...(this.deps.now ? { now: this.deps.now } : {}),
      onProblem: (problem) => this.deps.onReplyProblem?.(ilinkBotId, problem),
      onDelivered: () => this.deps.onReplyDelivered?.(ilinkBotId)
    })
      .drain()
      .catch((error: unknown) => {
        console.warn('[weixin-bridge] reply drain failed', error)
        return false
      })
    if (drained) {
      this.retryDelays.delete(ilinkBotId)
      return
    }
    // A stopped host or a leaving account has nothing to retry: its next wake starts over.
    if (this.stopped || !this.deps.getClient(ilinkBotId)) {
      this.retryDelays.delete(ilinkBotId)
      this.clearRetry(ilinkBotId)
      return
    }
    const delayMs = this.nextRetryDelay(ilinkBotId)
    console.warn('[weixin-bridge] answers still owed after a drain; retrying', {
      ilinkBotId,
      retryInMs: delayMs
    })
    this.scheduleRetry(ilinkBotId, delayMs)
  }

  private nextRetryDelay(ilinkBotId: string): number {
    const base = this.deps.retryDelayMs ?? RETRY_MIN_MS
    const attempt = this.retryDelays.get(ilinkBotId) ?? 0
    const next = Math.min(RETRY_MAX_MS, Math.max(100, base) * 2 ** attempt)
    this.retryDelays.set(ilinkBotId, attempt + 1)
    return next
  }

  private scheduleRetry(ilinkBotId: string, delayMs: number): void {
    this.clearRetry(ilinkBotId)
    const timer = setTimeout(() => {
      this.retryTimers.delete(ilinkBotId)
      void this.drainReplies(ilinkBotId)
    }, delayMs)
    timer.unref?.()
    this.retryTimers.set(ilinkBotId, timer)
  }

  private clearRetry(ilinkBotId: string): void {
    const pending = this.retryTimers.get(ilinkBotId)
    if (pending) {
      clearTimeout(pending)
      this.retryTimers.delete(ilinkBotId)
    }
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
