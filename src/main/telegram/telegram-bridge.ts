// Bridges TelegramRouter events to ExternalConversationSeam, live status, inline buttons & outbox.
import type { Bot } from '../../shared/bot-types'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  parseTelegramConversationExternalId,
  type TelegramRoutedCallback,
  type TelegramRoutedMessage
} from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import {
  buildStopKeyboard,
  deliverTelegramAnswer,
  drainTelegramOutboxForBot,
  postTelegramPrompt,
  resolveTelegramCallback,
  telegramReplyAccount,
  type PendingTelegramPrompt
} from './telegram-bridge-delivery'
import { TelegramTurnSlots } from './telegram-bridge-slots'
import { prepareInboundTelegramText, type SaveTelegramFile } from './telegram-media'
import type { TelegramStateStore } from './telegram-state-store'

export { telegramReplyAccount }

const noFileStore: SaveTelegramFile = () => Promise.reject(new Error('no attachment store'))

export type TelegramBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: TelegramStateStore
  getClient: (id: string) => TelegramBotApiClient | null
  listConnectedBotIds: () => string[]
  getBotForTelegramId: (id: string) => Bot | null
  replyJournal?: () => ConnectorReplyJournal | null
  /** Where a received file is saved for the turn; without one, files are named as not attached. */
  saveFile?: SaveTelegramFile
  now?: () => number
  statusThrottleMs?: number
}

export class TelegramBridge {
  private readonly slots: TelegramTurnSlots
  private readonly prompts = new Map<string, PendingTelegramPrompt>()
  private readonly draining = new Map<string, Promise<void>>()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private unwatch: (() => void) | null = null

  constructor(private readonly deps: TelegramBridgeDeps) {
    this.slots = new TelegramTurnSlots(deps.stateStore, () => this.now())
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  startWatching(): void {
    const seam = this.unwatch ? null : this.deps.seam()
    if (seam) {
      this.unwatch = seam.watch(this.deps.host(), (e) => {
        void this.handleSeamEvent(e).catch((err: unknown) => console.warn('[telegram-bridge]', err))
      })
    }
  }

  stopWatching(): void {
    this.unwatch?.()
    this.unwatch = null
    this.clearBot()
    this.prompts.clear()
  }

  clearBot(id?: string): void {
    this.slots.clearBot(id)
    for (const [botId, timer] of this.retryTimers.entries()) {
      if (!id || botId === id) {
        clearTimeout(timer)
        this.retryTimers.delete(botId)
      }
    }
  }

  async deliverScheduledReply(externalId: string, markdown: string): Promise<boolean> {
    const target = parseTelegramConversationExternalId(externalId)
    const client = target ? this.deps.getClient(target.telegramBotId) : null
    if (!target || !client) {
      return false
    }
    const botName = this.deps.getBotForTelegramId(target.telegramBotId)?.name ?? 'Orca'
    await deliverTelegramAnswer({
      client,
      stateStore: this.deps.stateStore,
      externalId,
      target,
      markdown,
      botName
    })
    return true
  }

  async dispatchInbound(routed: TelegramRoutedMessage): Promise<void> {
    const seam = this.deps.seam()
    const client = this.deps.getClient(routed.botRef.telegramBotId)
    if (!seam || !client) {
      return
    }
    const { chatId, telegramBotId } = routed.target
    const noticeKey = `n:${chatId}:${routed.message.message_id}`
    const text = await prepareInboundTelegramText(
      client,
      routed.message,
      routed.target,
      [routed.contextBlock, routed.text],
      () => this.deps.stateStore.claimMessage(telegramBotId, noticeKey, this.now()),
      this.deps.saveFile ?? noFileStore
    )
    if (!text) {
      return
    }
    this.startWatching()
    const { target, externalId, message } = routed
    const msgId = message.message_id
    const key = { source: 'telegram' as const, externalId }
    const deliveryId = `tg:${target.telegramBotId}:${target.chatId}:${msgId}`
    // A repeat of a delivery the seam already took starts no turn, so it gets no status.
    if (seam.receipts.known(key, deliveryId)) {
      return
    }
    const slot = await this.slots.open(client, target, externalId, msgId)
    const place = {
      kind: routed.isDm ? ('direct_message' as const) : ('group_message' as const),
      id: message.chat.title ?? `@${routed.botRef.botUsername}`
    }
    const asker = {
      userId: routed.senderId,
      name: routed.senderName,
      role: routed.role,
      place,
      text,
      context: []
    }
    const reply = { account: telegramReplyAccount(target.telegramBotId) }
    const host = this.deps.host()
    try {
      let sent: Awaited<ReturnType<ExternalConversationSeam['send']>> | null = null
      if (!routed.isNewThread && seam.linkedChat?.(key)) {
        try {
          sent = await seam.send(host, key, deliveryId, { text, asker, reply })
        } catch (err) {
          if (!(err instanceof Error && err.message === 'external_conversation_not_found')) {
            throw err
          }
        }
      }
      const res =
        !sent || (sent.outcome === 'refused' && sent.reason === 'chat_gone')
          ? await seam.start(host, key, deliveryId, {
              agent: routed.bot.agent,
              target: { kind: routed.isDm ? 'bot-chat' : 'bot', botId: routed.bot.id },
              prompt: text,
              asker,
              reply
            })
          : sent
      if (('initial' in res ? res.initial.outcome : res.outcome) === 'refused') {
        await this.slots.finish(client, externalId, slot)
      }
    } catch (err) {
      await this.slots.finish(client, externalId, slot)
      throw err
    }
  }

  handleCallback(cb: TelegramRoutedCallback): Promise<void> {
    const client = this.deps.getClient(cb.botRef.telegramBotId)
    if (!client) {
      return Promise.resolve()
    }
    return resolveTelegramCallback({
      cb,
      client,
      seam: this.deps.seam(),
      host: this.deps.host,
      stopIndex: this.slots.stopIndex,
      prompts: this.prompts
    })
  }

  async drainReplies(onlyBotId?: string): Promise<void> {
    const journal = this.deps.replyJournal?.() ?? null
    if (!journal) {
      return
    }
    const ids = onlyBotId ? [onlyBotId] : this.deps.listConnectedBotIds()
    await Promise.all(
      ids.map((id) => {
        const client = this.deps.getClient(id)
        // A pending retry timer is this bot's retry-after deadline; the timer drains when it fires.
        if (!client || this.retryTimers.has(id)) {
          return Promise.resolve()
        }
        const run =
          this.draining.get(id) ??
          drainTelegramOutboxForBot({
            journal,
            telegramBotId: id,
            client,
            stateStore: this.deps.stateStore,
            getBot: () => this.deps.getBotForTelegramId(id),
            // One slot per message the answer covers; the first carries the reply target.
            finishSlot: async (extId, count) => {
              const slot = await this.slots.finish(client, extId)
              for (let i = 1; i < count; i += 1) {
                await this.slots.finish(client, extId)
              }
              return slot
            },
            onRetryAfter: (delayMs) => this.scheduleDrainRetry(id, delayMs),
            now: () => this.now()
          }).finally(() => this.draining.delete(id))
        this.draining.set(id, run)
        return run
      })
    )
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
    if (event.kind === 'activity') {
      const head = this.slots.turns.get(externalId)?.[0]
      const now = this.now()
      if (
        head?.statusMessageId &&
        now - head.lastEditedAt >= (this.deps.statusThrottleMs ?? 3_000)
      ) {
        head.lastEditedAt = now
        await client
          .editMessageText({
            chatId: target.chatId,
            messageId: head.statusMessageId,
            text: event.text || 'Working on it…',
            replyMarkup: buildStopKeyboard(head.shortTurnId)
          })
          .catch(() => undefined)
      }
    } else if (event.kind === 'prompt' && !event.answered) {
      const posted = await postTelegramPrompt(client, target, externalId, event.prompt)
      if (posted) {
        this.prompts.set(posted.token, posted.entry)
      }
    } else if (event.kind === 'turn-ended') {
      const bot = this.deps.getBotForTelegramId(target.telegramBotId)
      if (event.origin === 'local' && bot?.telegramMirror && event.lastAssistantMessage?.trim()) {
        await deliverTelegramAnswer({
          client,
          stateStore: this.deps.stateStore,
          externalId,
          target,
          markdown: event.lastAssistantMessage,
          botName: bot.name
        }).catch(() => undefined)
      }
      const head = this.slots.turns.get(externalId)?.[0]
      await this.drainReplies(target.telegramBotId)
      // Same head means the drain answered nothing here; otherwise the head is the next queued message.
      if (head && this.slots.turns.get(externalId)?.[0] === head) {
        await this.slots.finish(client, externalId)
      }
    }
  }
}
