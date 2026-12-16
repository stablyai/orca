// In-memory bounded ring buffer of recent seen group/topic messages (Telegram has no history API).
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import {
  localConnectorContextItem,
  type LocalConnectorContextLine
} from '../external-conversations/local-connector-admission'

export const TELEGRAM_RECENT_CONTEXT_MAX_MESSAGES = 20
export const TELEGRAM_RECENT_CONTEXT_MAX_RINGS = 256
export const TELEGRAM_RECENT_CONTEXT_MAX_CHARS = 1000

export type TelegramRecentMessage = {
  messageId: number
  senderId: string
  senderName: string
  text: string
  timestampSec: number
}

function ringKey(chatId: number, topicId?: number): string {
  return `${chatId}:${topicId ?? 0}`
}

export class TelegramRecentContext {
  private readonly perBot = new Map<string, Map<string, TelegramRecentMessage[]>>()
  private readonly teammate = new Map<string, LocalConnectorContextLine[]>()
  private readonly maxMessages: number
  private readonly maxRings: number

  constructor(options?: { maxMessages?: number; maxRings?: number }) {
    this.maxMessages = options?.maxMessages ?? TELEGRAM_RECENT_CONTEXT_MAX_MESSAGES
    this.maxRings = options?.maxRings ?? TELEGRAM_RECENT_CONTEXT_MAX_RINGS
  }

  push(
    telegramBotId: string,
    chatId: number,
    topicId: number | undefined,
    entry: TelegramRecentMessage
  ): void {
    const text = entry.text.trim()
    if (!text) {
      return
    }
    let rings = this.perBot.get(telegramBotId)
    if (!rings) {
      rings = new Map()
      this.perBot.set(telegramBotId, rings)
    }
    const key = ringKey(chatId, topicId)
    const existing = rings.get(key) ?? []
    // Refresh LRU order by re-inserting.
    rings.delete(key)
    const clipped: TelegramRecentMessage = {
      ...entry,
      text:
        text.length > TELEGRAM_RECENT_CONTEXT_MAX_CHARS
          ? `${sliceAtCodeUnitLimit(text, TELEGRAM_RECENT_CONTEXT_MAX_CHARS - 1)}…`
          : text
    }
    const next = [...existing.filter((m) => m.messageId !== clipped.messageId), clipped].slice(
      -this.maxMessages
    )
    rings.set(key, next)
    while (rings.size > this.maxRings) {
      const oldestKey = rings.keys().next().value
      if (oldestKey === undefined) {
        break
      }
      rings.delete(oldestKey)
    }
  }

  readExcluding(
    telegramBotId: string,
    chatId: number,
    topicId: number | undefined,
    excludeMessageId?: number
  ): TelegramRecentMessage[] {
    const list = this.perBot.get(telegramBotId)?.get(ringKey(chatId, topicId)) ?? []
    return excludeMessageId === undefined
      ? [...list]
      : list.filter((m) => m.messageId !== excludeMessageId)
  }

  readContextItems(
    telegramBotId: string,
    chatId: number,
    topicId: number | undefined,
    excludeMessageId: number | undefined,
    roleOf: (senderId: string) => 'owner' | 'member' | null
  ): ConnectorContextItem[] {
    return this.readExcluding(telegramBotId, chatId, topicId, excludeMessageId).map((m) =>
      localConnectorContextItem(
        { userId: m.senderId, name: m.senderName, text: m.text },
        roleOf(m.senderId)
      )
    )
  }

  migrateChat(telegramBotId: string, oldChatId: number, newChatId: number): void {
    const rings = this.perBot.get(telegramBotId)
    if (!rings) {
      return
    }
    const prefix = `${oldChatId}:`
    const moved: [string, TelegramRecentMessage[]][] = []
    for (const [key, list] of rings.entries()) {
      if (key.startsWith(prefix)) {
        moved.push([`${newChatId}:${key.slice(prefix.length)}`, list])
        rings.delete(key)
      }
    }
    for (const [nextKey, list] of moved) {
      rings.set(nextKey, list)
    }
  }

  pushTeammate(conversationId: string, entry: LocalConnectorContextLine): void {
    const prev = this.teammate.get(conversationId) ?? []
    this.teammate.set(conversationId, [...prev, entry].slice(-this.maxMessages))
  }

  takeTeammateContext(conversationId: string): ConnectorContextItem[] {
    const buffered = this.teammate.get(conversationId) ?? []
    this.teammate.delete(conversationId)
    return buffered.map((line) => localConnectorContextItem(line, null))
  }

  clearBot(telegramBotId: string): void {
    this.perBot.delete(telegramBotId)
    const prefix = `telegram:${telegramBotId}:`
    for (const key of this.teammate.keys()) {
      if (key.startsWith(prefix)) {
        this.teammate.delete(key)
      }
    }
  }

  ringCount(telegramBotId: string): number {
    return this.perBot.get(telegramBotId)?.size ?? 0
  }
}
