// Per-conversation active turn slot manager (typing refresh via chained setTimeout, status message & Stop index).
import { randomBytes } from 'node:crypto'
import type { TelegramConversationTarget } from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { buildStopKeyboard } from './telegram-bridge-delivery'
import type { TelegramStateStore } from './telegram-state-store'

const MAX_SLOT_TTL_MS = 10 * 60_000
const TYPING_REFRESH_MS = 4_500

export type TurnSlot = {
  shortTurnId: string
  target: TelegramConversationTarget
  replyToMessageId: number
  statusMessageId?: number
  lastEditedAt: number
  startedAt: number
  typingTimer?: ReturnType<typeof setTimeout>
  active: boolean
}

export class TelegramTurnSlots {
  readonly turns = new Map<string, TurnSlot[]>()
  readonly stopIndex = new Map<string, string>()

  constructor(
    private readonly stateStore: TelegramStateStore,
    private readonly now: () => number
  ) {}

  async open(
    client: TelegramBotApiClient,
    target: TelegramConversationTarget,
    externalId: string,
    msgId: number
  ): Promise<TurnSlot> {
    const threadId = target.kind === 'topic' ? target.threadId : undefined
    void client
      .setMessageReaction({ chatId: target.chatId, messageId: msgId, emoji: '👀' })
      .catch(() => undefined)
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
    const tick = (): void => {
      if (!slot.active) {
        return
      }
      if (this.now() - slot.startedAt >= MAX_SLOT_TTL_MS) {
        void this.finish(client, externalId)
        return
      }
      slot.typingTimer = setTimeout(() => {
        if (slot.active) {
          sendTyping()
          tick()
        }
      }, TYPING_REFRESH_MS)
      slot.typingTimer.unref?.()
    }
    tick()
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
      await this.stateStore.addMessageToThread(
        target.telegramBotId,
        externalId,
        statusMsg.message_id
      )
    }
    this.turns.set(externalId, [...(this.turns.get(externalId) ?? []), slot])
    this.stopIndex.set(slot.shortTurnId, externalId)
    return slot
  }

  /** Closes the conversation's oldest slot, or exactly `only` when given. */
  async finish(
    client: TelegramBotApiClient,
    externalId: string,
    only?: TurnSlot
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
    slot.active = false
    clearTimeout(slot.typingTimer)
    slot.typingTimer = undefined
    this.stopIndex.delete(slot.shortTurnId)
    if (slot.statusMessageId !== undefined) {
      await client
        .deleteMessage({ chatId: slot.target.chatId, messageId: slot.statusMessageId })
        .catch(() => undefined)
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

  clearBot(id?: string): void {
    const prefix = id ? `telegram:${id}:` : ''
    for (const [key, q] of this.turns.entries()) {
      if (prefix && !key.startsWith(prefix)) {
        continue
      }
      for (const s of q) {
        s.active = false
        clearTimeout(s.typingTimer)
        this.stopIndex.delete(s.shortTurnId)
      }
      this.turns.delete(key)
    }
  }
}
