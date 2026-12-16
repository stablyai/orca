import { deliverLocalMessage } from '../external-conversations/local-connector-admission'
// Bridges TelegramRouter events to ExternalConversationSeam, live status, inline buttons & outbox.
import type { Bot } from '../../shared/bot-types'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import {
  parseTelegramConversationExternalId,
  type TelegramRoutedCallback,
  type TelegramRoutedMessage
} from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import {
  postTelegramPrompt,
  resolveTelegramCallback,
  retireTelegramPrompts,
  telegramReplyAccount,
  type PendingTelegramPrompt
} from './telegram-bridge-delivery'
import {
  createTelegramTurnUi,
  finishTelegramTurns,
  telegramDeliveryId,
  type TelegramTurnUi
} from './telegram-bridge-slots'
import { prepareInboundTelegramText } from './telegram-media'
import {
  drainTelegramOutboxForBot,
  handleTelegramTurnEndReply,
  TelegramAnswerProgress
} from './telegram-reply-drain'
import type { TelegramStateStore } from './telegram-state-store'
import { asLocalBridge } from '../external-conversations/external-conversation-watch-audiences'
import type { OutboundFileItem } from '../local-connectors/outbound-files'
import { sendTelegramFiles } from './telegram-outbound-files'

export { telegramReplyAccount }

export type TelegramBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: TelegramStateStore
  getClient: (id: string) => TelegramBotApiClient | null
  listConnectedBotIds: () => string[]
  getBotForTelegramId: (id: string) => Bot | null
  replyJournal?: () => ConnectorReplyJournal | null
  now?: () => number
  statusThrottleMs?: number
}

export class TelegramBridge {
  private readonly turnUi: TelegramTurnUi
  private readonly ackReactions: ConnectorAckReactions<{ chatId: number; messageId: number }>
  private readonly prompts = new ConnectorPromptCards<PendingTelegramPrompt>((p) => p.token)
  private readonly answering = new Set<string>()
  private readonly draining = new Map<string, Promise<void>>()
  // A wake during a drain: that drain reads again once it finishes, so a reply filled after its read
  // is not left owed.
  private readonly drainAgain = new Set<string>()
  private readonly progress = new TelegramAnswerProgress()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private unwatch: (() => void) | null = null

  constructor(private readonly deps: TelegramBridgeDeps) {
    this.turnUi = createTelegramTurnUi({ ...deps, now: () => this.now() })
    this.ackReactions = new ConnectorAckReactions(async (botId, _id, t) => {
      await deps.getClient(botId)?.setMessageReaction({ chatId: t.chatId, messageId: t.messageId })
    }, '[telegram-bridge]')
  }

  private now = (): number => this.deps.now?.() ?? Date.now()

  startWatching(): void {
    const seam = this.unwatch ? null : this.deps.seam()
    if (seam) {
      this.unwatch = seam.watch(asLocalBridge(this.deps.host()), (e) => {
        void this.handleSeamEvent(e).catch((err: unknown) => console.warn('[telegram-bridge]', err))
      })
    }
  }

  stopWatching(): void {
    this.unwatch?.()
    this.unwatch = null
    this.clearBot()
  }

  clearBot(id?: string): void {
    this.turnUi.clearAccount(id)
    this.ackReactions.forget(id)
    this.progress.clearBot(id)
    this.prompts.clear(id ? `telegram:${id}:` : '')
    for (const [botId, timer] of this.retryTimers.entries()) {
      if (!id || botId === id) {
        clearTimeout(timer)
        this.retryTimers.delete(botId)
      }
    }
  }

  async dispatchInbound(routed: TelegramRoutedMessage): Promise<void> {
    const seam = this.deps.seam()
    const client = this.deps.getClient(routed.botRef.telegramBotId)
    if (!seam || !client) {
      return
    }
    const { chatId, telegramBotId } = routed.target
    const noticeKey = `n:${chatId}:${routed.message.message_id}`
    const { text, images } = await prepareInboundTelegramText(
      client,
      routed.message,
      routed.target,
      [routed.text],
      () =>
        this.deps.getClient(telegramBotId) === client
          ? this.deps.stateStore.claimMessage(telegramBotId, noticeKey, this.now())
          : Promise.resolve(false),
      { agent: routed.bot.agent, ensureChat: () => this.deps.host().chat?.ensure() }
    )
    if (!text || this.deps.getClient(telegramBotId) !== client) {
      return
    }
    this.startWatching()
    const { target, externalId, message } = routed
    const msgId = message.message_id
    const key = { source: 'telegram' as const, externalId }
    const deliveryId = telegramDeliveryId(target.telegramBotId, target.chatId, msgId)
    // A repeat of a delivery the seam already took starts no turn, so it gets no status.
    if (seam.receipts.known(key, deliveryId)) {
      return
    }
    const addReaction = client
      .setMessageReaction({ chatId: target.chatId, messageId: msgId, emoji: '👀' })
      .then(() => ({ chatId: target.chatId, messageId: msgId }))
    this.ackReactions.track(telegramBotId, deliveryId, addReaction, externalId)
    let slot
    try {
      slot = await this.turnUi.open({
        accountId: telegramBotId,
        externalId,
        deliveryId,
        meta: { client, target, replyToMessageId: msgId }
      })
      if (!slot.active) {
        await this.ackReactions.clear(telegramBotId, [deliveryId])
      }
      const result = await deliverLocalMessage(
        seam,
        this.deps.host(),
        key,
        deliveryId,
        {
          agent: routed.bot.agent,
          target: { kind: 'bot', botId: routed.bot.id },
          prompt: text,
          asker: {
            userId: routed.senderId,
            name: routed.senderName,
            role: routed.role,
            place: {
              kind: routed.isDm ? 'direct_message' : 'group_message',
              id: message.chat.title ?? `@${routed.botRef.botUsername}`
            },
            text,
            context: routed.context
          },
          reply: { account: telegramReplyAccount(telegramBotId) },
          ...(images.length > 0 ? { images } : {})
        },
        routed.isNewThread
      )
      if (result.outcome === 'refused') {
        await this.turnUi.finishSlot(externalId, slot)
        await this.ackReactions.clear(telegramBotId, [deliveryId])
      }
    } catch (err) {
      if (slot) {
        await this.turnUi.finishSlot(externalId, slot)
      }
      await this.ackReactions.clear(telegramBotId, [deliveryId])
      throw err
    }
  }

  handleCallback(cb: TelegramRoutedCallback): Promise<void> {
    const client = this.deps.getClient(cb.botRef.telegramBotId)
    return !client
      ? Promise.resolve()
      : resolveTelegramCallback({
          cb,
          client,
          seam: this.deps.seam(),
          host: this.deps.host,
          resolveStop: (token) => this.turnUi.resolveStopByToken(token),
          prompts: this.prompts,
          answering: this.answering
        })
  }

  async drainReplies(onlyBotId?: string): Promise<void> {
    const ids = onlyBotId ? [onlyBotId] : this.deps.listConnectedBotIds()
    await Promise.all(ids.map((id) => this.drainBot(id)))
  }

  sendFiles = (externalId: string, _replyId: string, files: readonly OutboundFileItem[]) =>
    sendTelegramFiles(this.deps, (id) => this.drainReplies(id), externalId, files)

  private drainBot(id: string): Promise<void> {
    const running = this.draining.get(id)
    if (running) {
      this.drainAgain.add(id)
      return running
    }
    const run = (async () => {
      try {
        do {
          this.drainAgain.delete(id)
          await this.drainOnce(id)
          // A pending retry timer is this bot's retry-after deadline; it drains when it fires.
        } while (this.drainAgain.has(id) && !this.retryTimers.has(id))
      } finally {
        // In the same step as the last check, so a wake after it starts a run of its own.
        this.draining.delete(id)
        this.drainAgain.delete(id)
      }
    })()
    this.draining.set(id, run)
    return run
  }

  private async drainOnce(id: string): Promise<void> {
    const journal = this.deps.replyJournal?.() ?? null
    const client = this.deps.getClient(id)
    if (!journal || !client || this.retryTimers.has(id)) {
      return
    }
    await drainTelegramOutboxForBot({
      journal,
      telegramBotId: id,
      client,
      stateStore: this.deps.stateStore,
      getBot: () => this.deps.getBotForTelegramId(id),
      finishSlot: (extId, count) => finishTelegramTurns(this.turnUi, extId, count),
      sweepOrphans: () => this.turnUi.sweepOrphans(id, journal, telegramReplyAccount(id)),
      clearAckReactions: (deliveryIds) => this.ackReactions.clear(id, deliveryIds),
      progress: this.progress,
      onRetryAfter: (delayMs) => this.scheduleDrainRetry(id, delayMs),
      now: () => this.now()
    })
  }

  private scheduleDrainRetry(id: string, delayMs: number): void {
    clearTimeout(this.retryTimers.get(id))
    const timer = setTimeout(
      () => {
        this.retryTimers.delete(id)
        void this.drainReplies(id)
      },
      Math.max(100, delayMs)
    )
    timer.unref?.()
    this.retryTimers.set(id, timer)
  }

  private async handleSeamEvent(event: ConversationEvent | ConversationSnapshot): Promise<void> {
    if (event.kind === 'snapshot' || event.conversation.source !== 'telegram') {
      return
    }
    const { externalId } = event.conversation
    const target = parseTelegramConversationExternalId(externalId)
    const client = target ? this.deps.getClient(target.telegramBotId) : null
    if (!target || !client) {
      return
    }
    if (event.kind === 'turn-started') {
      this.turnUi.bindTurnId(externalId, event.at, event.deliveryId)
    }
    if (
      await this.prompts.handle(event, {
        post: (p) => postTelegramPrompt(client, this.deps.stateStore, target, externalId, p),
        retire: (cards, why) => retireTelegramPrompts(client, cards, why)
      })
    ) {
      return
    }
    if (event.kind === 'unlinked') {
      await this.ackReactions.clearConversation(target.telegramBotId, externalId)
      return
    }
    if (event.kind === 'activity') {
      await this.turnUi.handleActivity(externalId, event.text || 'Working on it…', event.turnId)
    } else if (event.kind === 'turn-ended') {
      const fallbackDelivered = await handleTelegramTurnEndReply({
        client,
        stateStore: this.deps.stateStore,
        target,
        bot: this.deps.getBotForTelegramId(target.telegramBotId),
        event,
        clearAckForTurnEnd: (botId, extId, deliveryId) =>
          deliveryId
            ? this.ackReactions.clear(botId, [deliveryId])
            : this.ackReactions.clearConversation(botId, extId, true)
      })
      const head = this.turnUi.turns.get(externalId)?.[0]
      await this.drainReplies(target.telegramBotId)
      // Same head means the drain answered nothing here; otherwise the head is the next queued message.
      // While a retry waits, the reply may still be owed, and its retry closes this slot itself.
      const sameHead = head && this.turnUi.turns.get(externalId)?.[0] === head
      if (sameHead && !this.retryTimers.has(target.telegramBotId)) {
        const clearAck = !fallbackDelivered && !(event.stateOnly && this.deps.replyJournal?.())
        await this.turnUi.finishSlot(externalId)
        if (clearAck) {
          await this.ackReactions.clear(target.telegramBotId, head.deliveryIds)
        }
      }
    }
  }
}
