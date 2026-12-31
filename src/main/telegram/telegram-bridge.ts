import { deliverLocalMessage } from '../external-conversations/local-connector-admission'
// Bridges TelegramRouter events to ExternalConversationSeam, live status, inline buttons & outbox.
import type { BotItemChatCard } from '../bots/items/bot-item-local-cards'
import type { Bot } from '#shared/bot-types'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { connectorRefusalSentence } from '#shared/connectors/connector-failure-copy'
import { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import {
  isBotAddressed,
  parseTelegramConversationExternalId,
  type TelegramRoutedCallback,
  type TelegramRoutedMessage,
  type TelegramDispatchOutcome
} from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import {
  handleTelegramPromptSeamEvent,
  putTelegramItemCard,
  resolveTelegramCallback,
  type PendingTelegramPrompt
} from './telegram-bridge-delivery'
import {
  createTelegramTurnUi,
  finishAdmittedTelegramTurns,
  finishTelegramTurns,
  renewEndedTelegramStop,
  settleTelegramTurnEnd,
  sweepTelegramOrphanStatuses,
  telegramDeliveryId,
  type TelegramTurnUi
} from './telegram-bridge-slots'
import { buildTelegramStartInput, prepareInboundTelegramText } from './telegram-media'
import { drainTelegramOutboxForBot, TelegramAnswerProgress } from './telegram-reply-drain'
import type { TelegramStateStore } from './telegram-state-store'
import { asLocalBridge } from '../external-conversations/external-conversation-watch-audiences'
import { turnStatusText } from '../local-connectors/plan-steps'
import type { OutboundFileItem, OutboundFileWords } from '../local-connectors/outbound-files'
import { sendTelegramFiles, telegramCaptionFor } from './telegram-outbound-files'
import { CHOICE_NOT_TAKEN } from './telegram-reply-choices'
import { answerTelegramByTyping } from './telegram-typed-answer'

export type TelegramBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: TelegramStateStore
  getClient: (id: string) => TelegramBotApiClient | null
  listConnectedBotIds: () => string[]
  getBotForTelegramId: (id: string) => Bot | null
  getInstallationId?: (id: string) => string | undefined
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
  /** Replies whose words a file is to carry, by delivery id, and the running upload of one, by
   *  conversation. Memory only: after a quit the outbox posts the words. */
  private readonly captions = new Set<string>()
  private readonly captioned = new Map<string, Promise<unknown>>()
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
      now: () => this.now(),
      liveness: deps,
      onGone: (slot) => this.ackReactions.clear(slot.accountId, slot.deliveryIds)
    })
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

  answeredByTyping = (routed: TelegramRoutedMessage): Promise<boolean> =>
    answerTelegramByTyping({
      routed,
      client: this.deps.getClient(routed.botRef.telegramBotId),
      seam: this.deps.seam(),
      host: this.deps.host(),
      cards: this.prompts
    })

  async dispatchInbound(
    routed: TelegramRoutedMessage,
    signal?: AbortSignal
  ): Promise<TelegramDispatchOutcome> {
    const seam = this.deps.seam()
    const client = this.deps.getClient(routed.botRef.telegramBotId)
    if (!seam || !client) {
      return 'refused'
    }
    const { telegramBotId } = routed.target
    // Saving the bot again replaces its client, not its installation: the message still counts.
    const connection = () =>
      this.deps.getClient(telegramBotId) && (this.deps.getInstallationId?.(telegramBotId) ?? '')
    const startedOn = connection()
    const isStale = () => signal?.aborted || connection() !== startedOn
    const noticeKey = `n:${routed.target.chatId}:${routed.message.message_id}`
    const { text, images } = await prepareInboundTelegramText(
      client,
      routed.message,
      routed.target,
      [routed.text],
      async () =>
        !isStale() && this.deps.stateStore.claimMessage(telegramBotId, noticeKey, this.now()),
      { agent: routed.bot.agent, ensureChat: () => this.deps.host().chat?.ensure(), signal }
    )
    if (!text || isStale()) {
      return 'refused'
    }
    this.startWatching()
    const { target, externalId, message } = routed
    const msgId = message.message_id
    const key = { source: 'telegram' as const, externalId }
    const deliveryId = telegramDeliveryId(target.telegramBotId, target.chatId, msgId)
    // A repeat of a delivery the seam already took starts no turn, so it gets no status.
    if (seam.receipts.known(key, deliveryId)) {
      return 'unknown'
    }
    const sentBefore = this.deps.stateStore.postsBefore(telegramBotId, target.chatId, msgId)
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
        { ...buildTelegramStartInput(routed, text, images), sentBefore },
        routed.isNewThread
      )
      // The chat has them, or was cleared after them; a command it refused leaves them for the next message.
      if (res.outcome === 'accepted' && (!res.answered || res.cleared)) {
        this.deps.stateStore.forgetPostsBefore(telegramBotId, target.chatId, msgId)
      }
      if (res.outcome !== 'accepted' || res.answered) {
        if (slot) {
          await this.turnUi.finishSlot(externalId, slot)
        }
        await this.ackReactions.clear(telegramBotId, [deliveryId])
        // Said to a person who asked it; an answer to another bot could start a loop.
        const asked =
          !message.from?.is_bot &&
          (routed.isDm ||
            routed.choiceNote ||
            isBotAddressed(message, telegramBotId, routed.botRef.botUsername))
        const sentence =
          asked &&
          res.outcome === 'refused' &&
          (connectorRefusalSentence(res, process.platform) ??
            (routed.choiceNote && !res.failure ? CHOICE_NOT_TAKEN : null))
        if (sentence && !isStale()) {
          await this.deps
            .getClient(telegramBotId)
            ?.sendMessage({
              chatId: target.chatId,
              text: sentence,
              messageThreadId: target.threadId,
              replyToMessageId: msgId
            })
            .catch((error: unknown) => console.warn('[telegram] refusal notice failed', error))
        }
        return res.outcome === 'accepted' ? 'taken' : res.outcome
      }
      this.ackReactions.setConversation(telegramBotId, deliveryId, externalId)
      if (!existing || !(await this.turnUi.joinSlot(existing, deliveryId))) {
        slot ??= await openSlot()
        slot.meta.admitted = true
      }
      return 'taken'
    } catch (err) {
      if (slot) {
        await this.turnUi.finishSlot(externalId, slot)
      }
      await this.ackReactions.clear(telegramBotId, [deliveryId])
      throw err
    }
  }

  handleCallback = (cb: TelegramRoutedCallback): Promise<void> => {
    const client = this.deps.getClient(cb.botRef.telegramBotId)
    return client
      ? resolveTelegramCallback({
          cb,
          client,
          seam: this.deps.seam(),
          host: this.deps.host,
          resolveStop: (token) => this.turnUi.resolveStopByToken(token),
          prompts: this.prompts,
          answering: this.answering,
          stateStore: this.deps.stateStore,
          dispatch: (message) => this.dispatchInbound(message)
        })
      : Promise.resolve()
  }

  async putItemCard(externalId: string, card: BotItemChatCard, ref?: string) {
    const target = parseTelegramConversationExternalId(externalId)
    const client = target && this.deps.getClient(target.telegramBotId)
    return client
      ? putTelegramItemCard(client, this.deps.stateStore, target, externalId, card, ref)
      : null
  }

  drainReplies = (onlyBotId?: string): Promise<void> =>
    Promise.all(
      (onlyBotId ? [onlyBotId] : this.deps.listConnectedBotIds()).map((id) => this.drainBot(id))
    ).then(() => undefined)

  captionFor = (externalId: string, replyDeliveryId: string, text: string) =>
    telegramCaptionFor(this.deps, externalId, replyDeliveryId, text)

  sendFiles = async (
    externalId: string,
    _replyId: string,
    files: readonly OutboundFileItem[],
    words?: OutboundFileWords
  ) => {
    const drain = () =>
      this.drainReplies(parseTelegramConversationExternalId(externalId)?.telegramBotId)
    if (!words) {
      await this.captioned.get(externalId)
      return sendTelegramFiles(this.deps, drain, externalId, files)
    }
    this.captions.add(words.id)
    try {
      await words.save()
      // What was queued before these words goes first; what comes later waits for the upload.
      do {
        await this.captioned.get(externalId)
        await drain()
      } while (this.captioned.has(externalId))
      const upload = sendTelegramFiles(this.deps, async () => undefined, externalId, files, words)
      this.captioned.set(
        externalId,
        upload.catch(() => undefined)
      )
      return await upload.finally(() => this.captioned.delete(externalId))
    } finally {
      this.captions.delete(words.id)
      void drain()
    }
  }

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
        finishSlot: (extId, ids) => finishTelegramTurns(this.turnUi, extId, ids),
        clearAckReactions: (deliveryIds) => this.ackReactions.clear(id, deliveryIds),
        progress: this.progress,
        isHeld: (externalId, deliveryId) =>
          this.captioned.has(externalId) || this.captions.has(deliveryId),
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
    if (event.kind === 'turn-started') {
      this.turnUi.bindTurnId(externalId, event.at, event.deliveryId)
    } else if (event.kind === 'turn-ended') {
      // Before any wait, as the next turn may begin during one.
      renewEndedTelegramStop(this.turnUi, event)
    }
    if (
      client &&
      (await handleTelegramPromptSeamEvent(this.prompts, client, this.deps, target, event))
    ) {
      return
    }
    const shared = { ui: this.turnUi, ackReactions: this.ackReactions, client, externalId }
    if (event.kind === 'unlinked') {
      return finishAdmittedTelegramTurns({ ...shared, botId: target.telegramBotId })
    }
    if (event.kind === 'activity' && client) {
      await this.turnUi.handleActivity(externalId, turnStatusText(event), event.turnId)
    } else if (event.kind === 'turn-ended') {
      await settleTelegramTurnEnd({
        ...shared,
        retryTimers: this.retryTimers,
        stateStore: this.deps.stateStore,
        target,
        bot: this.deps.getBotForTelegramId(target.telegramBotId),
        event,
        hasJournal: Boolean(this.deps.replyJournal?.()),
        now: this.now,
        drainReplies: (botId) => this.drainReplies(botId)
      })
    }
  }
}
