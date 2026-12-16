// Per-conversation active turn slot manager (typing refresh via chained setTimeout, status message & Stop index).
import { randomBytes } from 'node:crypto'
import { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { TelegramConversationTarget } from './telegram-addressing'
import { TelegramApiError } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { buildStopKeyboard } from './telegram-bridge-delivery'
import type { TelegramStateStore } from './telegram-state-store'

const TYPING_REFRESH_MS = 4_500

export const telegramDeliveryId = (botId: string, chatId: number, msgId: number): string =>
  `tg:${botId}:${chatId}:${msgId}`

export type TurnSlot = {
  shortTurnId: string
  target: TelegramConversationTarget
  replyToMessageId: number
  statusMessageId?: number
  lastEditedAt: number
  startedAt: number
  typingTimer?: ReturnType<typeof setTimeout>
  active: boolean
  admitted?: boolean
}

const isPermanentDeleteError = (err: unknown): boolean =>
  err instanceof TelegramApiError &&
  (err.httpStatus === 400 || err.httpStatus === 403 || err.httpStatus === 404)

export class TelegramTurnSlots {
  readonly turns = new Map<string, TurnSlot[]>()
  readonly stopIndex = new Map<string, string>()
  private readonly opening = new Set<TurnSlot>()
  private readonly ackReactions?: ConnectorAckReactions<{ chatId: number; messageId: number }>

  constructor(
    private readonly stateStore: TelegramStateStore,
    private readonly now: () => number,
    getClient?: (id: string) => TelegramBotApiClient | null,
    private readonly liveness?: {
      seam: () => ExternalConversationSeam | null
      host: () => ExternalConversationHost
    }
  ) {
    if (getClient) {
      this.ackReactions = new ConnectorAckReactions(async (botId, _id, t) => {
        await getClient(botId)?.setMessageReaction({ chatId: t.chatId, messageId: t.messageId })
      }, '[telegram-bridge]')
    }
  }

  async open(
    client: TelegramBotApiClient,
    target: TelegramConversationTarget,
    externalId: string,
    msgId: number
  ): Promise<TurnSlot> {
    const threadId = target.kind === 'topic' ? target.threadId : undefined
    const deliveryId = telegramDeliveryId(target.telegramBotId, target.chatId, msgId)
    const addReaction = client
      .setMessageReaction({ chatId: target.chatId, messageId: msgId, emoji: '👀' })
      .then(() => ({ chatId: target.chatId, messageId: msgId }))
    if (this.ackReactions) {
      this.ackReactions.track(target.telegramBotId, deliveryId, addReaction, externalId)
    } else {
      void addReaction.catch(() => undefined)
    }
    const sendTyping = () =>
      void client
        .sendChatAction({ chatId: target.chatId, action: 'typing', messageThreadId: threadId })
        .catch(() => undefined)
    sendTyping()
    const now = this.now()
    const slot: TurnSlot = {
      shortTurnId: randomBytes(4).toString('hex'),
      target,
      replyToMessageId: msgId,
      lastEditedAt: now,
      startedAt: now,
      active: true
    }
    this.opening.add(slot)
    const tick = (): void => {
      if (!slot.active) {
        return
      }
      slot.typingTimer = setTimeout(() => {
        if (!slot.active) {
          return
        }
        if (this.isTurnGone(externalId, slot)) {
          void this.finish(client, externalId, slot, { clearAck: true })
          return
        }
        sendTyping()
        tick()
      }, TYPING_REFRESH_MS)
      slot.typingTimer.unref?.()
    }
    tick()
    try {
      const statusMsg = await client
        .sendMessage({
          chatId: target.chatId,
          text: 'Working on it…',
          messageThreadId: threadId,
          replyToMessageId: msgId,
          replyMarkup: buildStopKeyboard(slot.shortTurnId)
        })
        .catch(() => null)
      if (statusMsg) {
        slot.statusMessageId = statusMsg.message_id
        if (slot.active) {
          await this.stateStore.addMessageToThread(
            target.telegramBotId,
            externalId,
            statusMsg.message_id
          )
          await this.stateStore.setPendingStatusMessage(
            target.telegramBotId,
            { chatId: target.chatId, messageId: statusMsg.message_id },
            true
          )
        }
      }
    } catch (error) {
      await this.retire(client, slot)
      await this.ackReactions?.clear(target.telegramBotId, [deliveryId])
      throw error
    } finally {
      this.opening.delete(slot)
    }
    if (!slot.active) {
      await this.retire(client, slot)
      await this.ackReactions?.clear(target.telegramBotId, [deliveryId])
      return slot
    }
    this.turns.set(externalId, [...(this.turns.get(externalId) ?? []), slot])
    this.stopIndex.set(slot.shortTurnId, externalId)
    return slot
  }

  /** Closes the conversation's oldest slot, or exactly `only` when given. */
  async finish(
    client: TelegramBotApiClient,
    externalId: string,
    only?: TurnSlot,
    options?: { clearAck?: boolean }
  ): Promise<TurnSlot | undefined> {
    const queue = this.turns.get(externalId)
    const slot = only ? queue?.find((s) => s === only) : queue?.[0]
    if (!queue || !slot) {
      return undefined
    }
    queue.splice(queue.indexOf(slot), 1)
    if (!queue?.length) {
      this.turns.delete(externalId)
    }
    this.stopIndex.delete(slot.shortTurnId)
    await this.retire(client, slot)
    if (options?.clearAck) {
      await this.clearSlotAck(slot)
    }
    return slot
  }

  /** Closes one slot per message an answer covers; the first, which carries the reply target. */
  async finishOldest(
    client: TelegramBotApiClient,
    externalId: string,
    count: number
  ): Promise<TurnSlot | undefined> {
    const first = await this.finish(client, externalId)
    for (let i = 1; i < count; i += 1) {
      await this.finish(client, externalId)
    }
    return first
  }

  clearAckDeliveries(botId: string, deliveryIds: readonly string[]): Promise<void> {
    return this.ackReactions?.clear(botId, deliveryIds) ?? Promise.resolve()
  }

  clearAckConversation(botId: string, externalId: string, oldestOnly = false): Promise<void> {
    return this.ackReactions?.clearConversation(botId, externalId, oldestOnly) ?? Promise.resolve()
  }

  clearAckForTurnEnd(botId: string, externalId: string, deliveryId?: string): Promise<void> {
    return deliveryId
      ? this.clearAckDeliveries(botId, [deliveryId])
      : this.clearAckConversation(botId, externalId, true)
  }

  async updateActivity(
    client: TelegramBotApiClient,
    externalId: string,
    text: string | undefined,
    throttleMs = 3_000
  ): Promise<void> {
    const head = this.turns.get(externalId)?.[0]
    const now = this.now()
    if (!head?.statusMessageId || now - head.lastEditedAt < throttleMs) {
      return
    }
    head.lastEditedAt = now
    await client
      .editMessageText({
        chatId: head.target.chatId,
        messageId: head.statusMessageId,
        text: text || 'Working on it…',
        replyMarkup: buildStopKeyboard(head.shortTurnId)
      })
      .catch(() => undefined)
  }

  /** Closes admitted slots for one conversation; keeps unadmitted slots (e.g. the send that triggered unlink). */
  async finishAdmitted(client: TelegramBotApiClient | null, externalId: string): Promise<boolean> {
    const queue = this.turns.get(externalId) ?? []
    const kept = queue.filter((s) => !s.admitted)
    if (kept.length > 0) {
      this.turns.set(externalId, kept)
    } else {
      this.turns.delete(externalId)
    }
    for (const slot of queue.filter((s) => s.admitted)) {
      this.stopIndex.delete(slot.shortTurnId)
      await this.retire(client, slot)
      if (kept.length > 0) {
        await this.clearSlotAck(slot)
      }
    }
    return kept.length > 0
  }

  /** Deletes persisted pre-restart status messages not owned by any live slot. */
  async cleanupStaleStatusMessages(client: TelegramBotApiClient, botId: string): Promise<void> {
    await this.stateStore.load().catch(() => undefined)
    const pending = this.stateStore.listPendingStatusMessages(botId)
    if (!pending.length) {
      return
    }
    const live = new Set(
      [...this.opening, ...[...this.turns.values()].flat()]
        .filter((s) => s.target.telegramBotId === botId && s.statusMessageId !== undefined)
        .map((s) => `${s.target.chatId}:${s.statusMessageId}`)
    )
    for (const entry of pending) {
      if (!live.has(`${entry.chatId}:${entry.messageId}`)) {
        await this.deleteTrackedStatus(client, botId, entry)
      }
    }
  }

  clearBot(id?: string): void {
    this.ackReactions?.forget(id)
    const prefix = id ? `telegram:${id}:` : ''
    for (const s of this.opening) {
      if (!id || s.target.telegramBotId === id) {
        this.stopSlot(s)
      }
    }
    for (const [key, q] of this.turns.entries()) {
      if (prefix && !key.startsWith(prefix)) {
        continue
      }
      for (const s of q) {
        this.stopSlot(s)
        this.stopIndex.delete(s.shortTurnId)
      }
      this.turns.delete(key)
    }
  }

  private isTurnGone(externalId: string, slot: TurnSlot): boolean {
    const seam = slot.admitted ? this.liveness?.seam() : null
    const chatHost = this.liveness?.host().chat
    if (!seam?.linkedChat || !chatHost) {
      return false
    }
    const linked = seam.linkedChat({ source: 'telegram', externalId })
    const chat = linked ? chatHost.current() : null
    return !linked || !chat || !chat.deps.store.getConversation(linked.sessionId)
  }

  private clearSlotAck({ target, replyToMessageId }: TurnSlot) {
    const id = telegramDeliveryId(target.telegramBotId, target.chatId, replyToMessageId)
    return this.ackReactions?.clear(target.telegramBotId, [id]) ?? Promise.resolve()
  }

  private async deleteTrackedStatus(
    client: TelegramBotApiClient,
    botId: string,
    entry: { chatId: number; messageId: number }
  ): Promise<void> {
    if (await client.deleteMessage(entry).then(() => true, isPermanentDeleteError)) {
      await this.stateStore.setPendingStatusMessage(botId, entry, false).catch(() => {})
    }
  }

  private async retire(client: TelegramBotApiClient | null, slot: TurnSlot): Promise<void> {
    this.stopSlot(slot)
    if (slot.statusMessageId !== undefined && client) {
      const { telegramBotId, chatId } = slot.target
      await this.deleteTrackedStatus(client, telegramBotId, {
        chatId,
        messageId: slot.statusMessageId
      })
    }
  }

  private stopSlot(slot: TurnSlot): void {
    slot.active = false
    clearTimeout(slot.typingTimer)
    slot.typingTimer = undefined
  }
}
