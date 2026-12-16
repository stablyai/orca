// Per-conversation active turn slot manager (typing refresh via chained setTimeout, status message & Stop index).
import { randomBytes } from 'node:crypto'
import { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import type { TelegramConversationTarget } from './telegram-addressing'
import { TelegramApiError } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { buildStopKeyboard } from './telegram-bridge-delivery'
import type { TelegramStateStore } from './telegram-state-store'
import type { TurnLiveness } from './telegram-turn-liveness'

const TYPING_REFRESH_MS = 4_500
// Two consecutive idle checks (~9s) confirm a turn is gone without racing async turn-ended reads.
const MAX_CONSECUTIVE_IDLE_TICKS = 2

export type { TurnLiveness }

export const telegramDeliveryId = (botId: string, chatId: number, msgId: number): string =>
  `tg:${botId}:${chatId}:${msgId}`

export type TurnSlot = {
  shortTurnId: string
  externalId?: string
  target: TelegramConversationTarget
  replyToMessageId: number
  statusMessageId?: number
  lastEditedAt: number
  startedAt: number
  typingTimer?: ReturnType<typeof setTimeout>
  active: boolean
  admitted?: boolean
  idleTicks?: number
}

const isPermanentDeleteError = (err: unknown): boolean =>
  err instanceof TelegramApiError &&
  (err.httpStatus === 400 || err.httpStatus === 403 || err.httpStatus === 404)

export class TelegramTurnSlots {
  readonly turns = new Map<string, TurnSlot[]>()
  readonly stopIndex = new Map<string, string>()
  private readonly opening = new Set<TurnSlot>()
  private readonly cleaningStatus = new Set<string>()
  private readonly ackReactions?: ConnectorAckReactions<{ chatId: number; messageId: number }>

  constructor(
    private readonly stateStore: TelegramStateStore,
    private readonly now: () => number,
    getClient?: (id: string) => TelegramBotApiClient | null,
    private readonly options?: {
      checkTurnState?: (externalId: string, slot: TurnSlot) => TurnLiveness
      shouldClearAckOnIdle?: () => boolean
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
      externalId,
      target,
      replyToMessageId: msgId,
      lastEditedAt: now,
      startedAt: now,
      active: true,
      admitted: false,
      idleTicks: 0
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
        const state = this.options?.checkTurnState?.(externalId, slot) ?? 'running'
        if (state === 'aborted') {
          this.clearBot(target.telegramBotId)
        } else if (state === 'gone') {
          void this.finish(client, externalId, slot, { clearAck: true })
        } else if (state === 'idle') {
          slot.idleTicks = (slot.idleTicks ?? 0) + 1
          if (slot.idleTicks >= MAX_CONSECUTIVE_IDLE_TICKS) {
            void this.finish(client, externalId, slot, {
              clearAck: this.options?.shouldClearAckOnIdle?.() ?? false
            })
          } else {
            tick()
          }
        } else {
          slot.idleTicks = 0
          sendTyping()
          tick()
        }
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
          await this.stateStore.addPendingStatusMessage(target.telegramBotId, {
            chatId: target.chatId,
            messageId: statusMsg.message_id
          })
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
      await this.ackReactions?.clear(slot.target.telegramBotId, [
        telegramDeliveryId(slot.target.telegramBotId, slot.target.chatId, slot.replyToMessageId)
      ])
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

  /** Closes every open or opening slot for one conversation (e.g. when its chat is unlinked). */
  async finishConversation(client: TelegramBotApiClient | null, externalId: string): Promise<void> {
    this.opening.forEach((s) => s.externalId === externalId && this.stopSlot(s))
    const queue = this.turns.get(externalId)
    this.turns.delete(externalId)
    for (const slot of queue ?? []) {
      this.stopIndex.delete(slot.shortTurnId)
      await this.retire(client, slot)
    }
  }

  /** Deletes persisted pre-restart status messages that no longer belong to any live slot. */
  async cleanupStaleStatusMessages(client: TelegramBotApiClient, botId: string): Promise<void> {
    await this.stateStore.load().catch(() => undefined)
    const pending = this.stateStore.listPendingStatusMessages(botId)
    if (pending.length === 0) {
      return
    }
    const live = new Set(
      [...this.opening, ...[...this.turns.values()].flat()]
        .filter((s) => s.target.telegramBotId === botId && s.statusMessageId !== undefined)
        .map((s) => `${s.target.chatId}:${s.statusMessageId}`)
    )
    for (const { chatId, messageId } of pending) {
      const key = `${chatId}:${messageId}`
      const lock = `${botId}:${key}`
      if (live.has(key) || this.cleaningStatus.has(lock)) {
        continue
      }
      this.cleaningStatus.add(lock)
      try {
        await this.deleteTrackedStatus(client, botId, chatId, messageId)
      } finally {
        this.cleaningStatus.delete(lock)
      }
    }
  }

  clearBot(id?: string): void {
    this.ackReactions?.forget(id)
    const prefix = id ? `telegram:${id}:` : ''
    for (const s of this.opening) {
      if (id && s.target.telegramBotId !== id) {
        continue
      }
      this.stopSlot(s)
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

  private async deleteTrackedStatus(
    client: TelegramBotApiClient,
    botId: string,
    chatId: number,
    messageId: number
  ): Promise<void> {
    const removed = await client
      .deleteMessage({ chatId, messageId })
      .then(() => true, isPermanentDeleteError)
    if (removed) {
      await this.stateStore.removePendingStatusMessage(botId, chatId, messageId).catch(() => {})
    }
  }

  private async retire(client: TelegramBotApiClient | null, slot: TurnSlot): Promise<void> {
    this.stopSlot(slot)
    if (slot.statusMessageId !== undefined && client) {
      await this.deleteTrackedStatus(
        client,
        slot.target.telegramBotId,
        slot.target.chatId,
        slot.statusMessageId
      )
    }
  }

  private stopSlot(slot: TurnSlot): void {
    slot.active = false
    clearTimeout(slot.typingTimer)
    slot.typingTimer = undefined
  }
}
