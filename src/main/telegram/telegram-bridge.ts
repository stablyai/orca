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
  type TelegramRoutedDraftStop,
  type TelegramRoutedMessage
} from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import {
  postTelegramPrompt,
  retireTelegramPrompts,
  type PendingTelegramPrompt
} from './telegram-bridge-delivery'
import { TelegramBridgeDraftController } from './telegram-bridge-draft'
import {
  createTelegramTurnUi,
  finishAdmittedTelegramTurns,
  finishTelegramTurns,
  settleTelegramTurnEnd,
  sweepTelegramOrphanStatuses,
  telegramDeliveryId,
  type TelegramTurnUi
} from './telegram-bridge-slots'
import { buildTelegramStartInput, prepareInboundTelegramText } from './telegram-media'
import { drainTelegramOutboxForBot, TelegramAnswerProgress } from './telegram-reply-drain'
import type { TelegramStateStore } from './telegram-state-store'
import { asLocalBridge } from '../external-conversations/external-conversation-watch-audiences'
import type { OutboundFileItem } from '../local-connectors/outbound-files'
import { sendTelegramFiles } from './telegram-outbound-files'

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
  draftThrottleMs?: number
}

export class TelegramBridge {
  private readonly turnUi: TelegramTurnUi
  private readonly drafts: TelegramBridgeDraftController
  private readonly ackReactions: ConnectorAckReactions<{ chatId: number; messageId: number }>
  private readonly prompts = new ConnectorPromptCards<PendingTelegramPrompt>((p) => p.token)
  private readonly answering = new Set<string>()
  private readonly draining = new Map<string, Promise<void>>()
  // A wake during a drain: that drain reads again once it finishes, so a reply filled after its read
  // is not left owed.
  private readonly drainAgain = new Set<string>()
  private readonly progress = new TelegramAnswerProgress()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly sweeping = new Map<string, object>()
  private unwatch: (() => void) | null = null

  constructor(private readonly deps: TelegramBridgeDeps) {
    this.ackReactions = new ConnectorAckReactions(async (botId, _id, t) => {
      await deps.getClient(botId)?.setMessageReaction({ chatId: t.chatId, messageId: t.messageId })
    }, '[telegram-bridge]')
    this.turnUi = createTelegramTurnUi({
      ...deps,
      now: this.now,
      liveness: deps,
      slotHooks: () => this.drafts,
      onGone: (slot) => this.ackReactions.clear(slot.accountId, slot.deliveryIds)
    })
    this.drafts = new TelegramBridgeDraftController({ ...deps, turnUi: this.turnUi, now: this.now })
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
    this.drafts.clearBot(id)
    this.turnUi.clearAccount(id)
    this.ackReactions.forget(id)
    void (id ? this.sweeping.delete(id) : this.sweeping.clear())
    this.progress.clearBot(id)
    this.prompts.clear(id ? `telegram:${id}:` : '')
    for (const [botId, timer] of this.retryTimers) {
      if (!id || botId === id) {
        clearTimeout(timer)
        this.retryTimers.delete(botId)
      }
    }
  }

  async dispatchInbound(routed: TelegramRoutedMessage, signal?: AbortSignal): Promise<void> {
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
        !signal?.aborted && this.deps.getClient(telegramBotId) === client
          ? this.deps.stateStore.claimMessage(telegramBotId, noticeKey, this.now())
          : Promise.resolve(false),
      { agent: routed.bot.agent, ensureChat: () => this.deps.host().chat?.ensure(), signal }
    )
    if (signal?.aborted || !text || this.deps.getClient(telegramBotId) !== client) {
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
    const ack = client
      .setMessageReaction({ chatId: target.chatId, messageId: msgId, emoji: '👀' })
      .then(() => ({ chatId: target.chatId, messageId: msgId }))
    this.ackReactions.track(telegramBotId, deliveryId, ack)
    const existing = this.turnUi.activeSlot(externalId)
    const openSlot = () =>
      this.turnUi.open({
        accountId: telegramBotId,
        externalId,
        deliveryId,
        meta: { client, target, replyToMessageId: msgId }
      })
    let slot: Awaited<ReturnType<TelegramTurnUi['open']>> | undefined
    try {
      slot = existing ? undefined : await openSlot()
      if (slot && !slot.active) {
        await this.ackReactions.clear(telegramBotId, [deliveryId])
      }
      const res = await deliverLocalMessage(
        seam,
        this.deps.host(),
        key,
        deliveryId,
        buildTelegramStartInput(routed, text, images),
        routed.isNewThread
      )
      if (res.outcome !== 'accepted') {
        if (slot) {
          await this.turnUi.finishSlot(externalId, slot)
        }
        await this.ackReactions.clear(telegramBotId, [deliveryId])
        return
      }
      this.ackReactions.setConversation(telegramBotId, deliveryId, externalId)
      if (!existing || !(await this.turnUi.joinSlot(existing, deliveryId))) {
        slot ??= await openSlot()
        slot.meta.admitted = true
      }
    } catch (err) {
      if (slot) {
        await this.turnUi.finishSlot(externalId, slot)
      }
      await this.ackReactions.clear(telegramBotId, [deliveryId])
      throw err
    }
  }

  handleInteraction = (d: TelegramRoutedCallback | TelegramRoutedDraftStop): Promise<void> =>
    d.kind === 'callback' ? this.handleCallback(d) : this.handleDraftStop(d)

  handleDraftStop = (stop: TelegramRoutedDraftStop): Promise<void> => this.drafts.handleStop(stop)

  handleCallback = (cb: TelegramRoutedCallback): Promise<void> =>
    this.drafts.handleCallback(cb, this.prompts, this.answering)

  drainReplies = (onlyBotId?: string): Promise<void> =>
    Promise.all(
      (onlyBotId ? [onlyBotId] : this.deps.listConnectedBotIds()).map((id) => this.drainBot(id))
    ).then(() => undefined)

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
        } while (this.drainAgain.has(id) && !this.retryTimers.has(id))
      } finally {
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
    if (!client || this.retryTimers.has(id)) {
      return
    }
    if (journal) {
      await drainTelegramOutboxForBot({
        ...this.deps,
        journal,
        telegramBotId: id,
        client,
        getBot: () => this.deps.getBotForTelegramId(id),
        finishSlot: (extId, count, ids) => finishTelegramTurns(this.turnUi, extId, count, ids),
        clearAckReactions: (deliveryIds) => this.ackReactions.clear(id, deliveryIds),
        progress: this.progress,
        onRetryAfter: (delayMs) => this.scheduleDrainRetry(id, delayMs),
        now: () => this.now()
      })
    }
    if (!this.retryTimers.has(id)) {
      void sweepTelegramOrphanStatuses({
        sweeping: this.sweeping,
        stateStore: this.deps.stateStore,
        ui: this.turnUi,
        botId: id,
        journal
      })
    }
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
    if (!target || (!client && event.kind !== 'turn-ended' && event.kind !== 'unlinked')) {
      return
    }
    const stopDraft = this.drafts.prepareSeamEvent(externalId, event)
    if (event.kind === 'turn-started') {
      this.turnUi.bindTurnId(externalId, event.at, event.deliveryId)
    }
    if (
      client &&
      (await this.prompts.handle(event, {
        post: (p) => postTelegramPrompt(client, this.deps.stateStore, target, externalId, p),
        retire: (cards, why) => retireTelegramPrompts(client, cards, why)
      }))
    ) {
      return
    }
    const shared = { ui: this.turnUi, ackReactions: this.ackReactions, client, externalId }
    if (event.kind === 'unlinked') {
      return finishAdmittedTelegramTurns({ ...shared, botId: target.telegramBotId })
    }
    if (event.kind === 'activity' && client) {
      await this.drafts.handleActivity(externalId, event)
    } else if (event.kind === 'turn-ended') {
      await stopDraft
      await settleTelegramTurnEnd({
        ...shared,
        retryTimers: this.retryTimers,
        stateStore: this.deps.stateStore,
        target,
        bot: this.deps.getBotForTelegramId(target.telegramBotId),
        event,
        hasJournal: Boolean(this.deps.replyJournal?.()),
        drainReplies: this.drainReplies
      })
    }
  }
}
