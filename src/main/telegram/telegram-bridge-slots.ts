// Per-conversation active turn slot manager (typing refresh via chained setTimeout, status message & Stop index).
import { randomBytes } from 'node:crypto'
import { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import type { TelegramConversationTarget } from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { buildStopKeyboard } from './telegram-bridge-delivery'
import type { TelegramStateStore } from './telegram-state-store'

const MAX_SLOT_TTL_MS = 10 * 60_000
const TYPING_REFRESH_MS = 4_500

export type TelegramAckTarget = { chatId: number; messageId: number }

const ackKey = (chatId: number, messageId: number): string => `${chatId}:${messageId}`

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
  private readonly opening = new Set<TurnSlot>()
  private readonly ackReactions?: ConnectorAckReactions<TelegramAckTarget>

  constructor(
    private readonly stateStore: TelegramStateStore,
    private readonly now: () => number,
    getClient?: (id: string) => TelegramBotApiClient | null
  ) {
    if (getClient) {
      this.ackReactions = new ConnectorAckReactions<TelegramAckTarget>(async (botId, _k, t) => {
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
    const key = ackKey(target.chatId, msgId)
    const addReaction = client
      .setMessageReaction({ chatId: target.chatId, messageId: msgId, emoji: '👀' })
      .then(() => ({ chatId: target.chatId, messageId: msgId }))
    if (this.ackReactions) {
      this.ackReactions.track(target.telegramBotId, key, addReaction, externalId)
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
      if (this.now() - slot.startedAt >= MAX_SLOT_TTL_MS) {
        void this.finish(client, externalId, slot)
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
        }
      }
    } catch (error) {
      await this.retire(client, slot)
      await this.ackReactions?.clear(target.telegramBotId, [key])
      throw error
    } finally {
      this.opening.delete(slot)
    }
    if (!slot.active) {
      await this.retire(client, slot)
      await this.ackReactions?.clear(target.telegramBotId, [key])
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
        ackKey(slot.target.chatId, slot.replyToMessageId)
      ])
    }
    return slot
  }

  /** Closes one slot per message an answer covers; returns all retired slots in FIFO order. */
  async finishOldestSlots(
    client: TelegramBotApiClient,
    externalId: string,
    count: number
  ): Promise<TurnSlot[]> {
    const retired: TurnSlot[] = []
    for (let i = 0; i < count; i += 1) {
      const slot = await this.finish(client, externalId)
      if (slot) {
        retired.push(slot)
      }
    }
    return retired
  }

  /** Closes one slot per message an answer covers; the first, which carries the reply target. */
  async finishOldest(
    client: TelegramBotApiClient,
    externalId: string,
    count: number
  ): Promise<TurnSlot | undefined> {
    return (await this.finishOldestSlots(client, externalId, count))[0]
  }

  clearAckTargets(botId: string, targets: readonly TelegramAckTarget[]): Promise<void> {
    return (
      this.ackReactions?.clear(
        botId,
        targets.map((t) => ackKey(t.chatId, t.messageId))
      ) ?? Promise.resolve()
    )
  }

  clearAckConversation(botId: string, externalId: string): Promise<void> {
    return this.ackReactions?.clearConversation(botId, externalId) ?? Promise.resolve()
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

  private async retire(client: TelegramBotApiClient, slot: TurnSlot): Promise<void> {
    this.stopSlot(slot)
    if (slot.statusMessageId !== undefined) {
      await client
        .deleteMessage({ chatId: slot.target.chatId, messageId: slot.statusMessageId })
        .catch(() => undefined)
    }
  }

  private stopSlot(slot: TurnSlot): void {
    slot.active = false
    clearTimeout(slot.typingTimer)
    slot.typingTimer = undefined
  }
}
