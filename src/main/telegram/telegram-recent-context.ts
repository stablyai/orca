// In-memory bounded ring buffer of recent seen group/topic messages (Telegram has no history API).
import type { Bot } from '../../shared/bot-types'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { localConnectorContextItem } from '../local-connectors/admission'
import { quotedAuthorAccess } from '../local-connectors/sender-role'
import { formatTelegramMessageRef } from './telegram-action-refs'
import type { TelegramMessage } from './telegram-api-types'
import { telegramTextWithLinks } from './telegram-linked-text'
import {
  hasTelegramAttachments,
  listTelegramAttachments,
  telegramFileLines,
  type TelegramAttachmentEntry
} from './telegram-media'
import { forwardedLabel } from './telegram-quoted-message'

export const TELEGRAM_RECENT_CONTEXT_MAX_MESSAGES = 20
/** Kept beside the others, so a bot that posts a lot pushes out no one else's there. */
const MAX_OVERHEARD_MESSAGES = 10
export const TELEGRAM_RECENT_CONTEXT_MAX_RINGS = 256
export const TELEGRAM_RECENT_CONTEXT_MAX_CHARS = 2000

export type TelegramRecentMessage = {
  messageId: number
  /** The two messages kept before it, which may have been pushed out since. */
  previousIds?: readonly number[]
  /** The reply chain it was posted in: a plain group's ring holds every chain. */
  chainRootId?: number
  senderId: string
  senderName: string
  fromBot?: boolean
  /** Another bot's message that wasn't a request to this one. */
  overheard?: boolean
  text: string
  attachments?: readonly TelegramAttachmentEntry[]
  migrated?: true
  timestampSec: number
}

function ringKey(chatId: number, topicId?: number): string {
  return `${chatId}:${topicId ?? 0}`
}

export class TelegramRecentContext {
  private readonly perBot = new Map<string, Map<string, TelegramRecentMessage[]>>()
  private readonly maxMessages: number
  private readonly maxRings: number

  constructor(options?: { maxMessages?: number; maxRings?: number }) {
    this.maxMessages = options?.maxMessages ?? TELEGRAM_RECENT_CONTEXT_MAX_MESSAGES
    this.maxRings = options?.maxRings ?? TELEGRAM_RECENT_CONTEXT_MAX_RINGS
  }

  pushMessage(
    telegramBotId: string,
    topicId: number | undefined,
    msg: TelegramMessage,
    sender: { id: string; name: string; fromBot?: boolean; overheard?: boolean },
    chainRootId?: number
  ): void {
    const text = telegramTextWithLinks(msg)
    const label = text || hasTelegramAttachments(msg) ? forwardedLabel(msg) : ''
    this.push(telegramBotId, msg.chat.id, topicId, {
      messageId: msg.message_id,
      chainRootId,
      senderId: sender.id,
      senderName: sender.name,
      fromBot: sender.fromBot,
      overheard: sender.overheard,
      text: label + text,
      attachments: listTelegramAttachments(msg),
      timestampSec: msg.date
    })
  }

  push(
    telegramBotId: string,
    chatId: number,
    topicId: number | undefined,
    entry: TelegramRecentMessage
  ): void {
    const text = entry.text.trim()
    const attachments = entry.attachments?.length ? [...entry.attachments] : undefined
    if (!text && !attachments) {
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
    const kept = existing.filter((m) => m.messageId !== entry.messageId)
    const clipped: TelegramRecentMessage = {
      ...entry,
      previousIds: kept.slice(-2).map((m) => m.messageId),
      attachments,
      text:
        text.length > TELEGRAM_RECENT_CONTEXT_MAX_CHARS
          ? `${sliceAtCodeUnitLimit(text, TELEGRAM_RECENT_CONTEXT_MAX_CHARS - 1)}…`
          : text
    }
    rings.set(key, this.newest([...kept, clipped]))
    while (rings.size > this.maxRings) {
      const oldestKey = rings.keys().next().value
      if (oldestKey === undefined) {
        break
      }
      rings.delete(oldestKey)
    }
  }

  private newest(list: TelegramRecentMessage[]): TelegramRecentMessage[] {
    const cut = list.filter((m) => !m.overheard).at(-this.maxMessages - 1)
    const recent = cut ? list.slice(list.indexOf(cut) + 1) : list
    const oldest = recent.filter((m) => m.overheard).at(-MAX_OVERHEARD_MESSAGES - 1)
    return recent.filter((m) => m !== oldest)
  }

  readExcluding(
    telegramBotId: string,
    chatId: number,
    topicId: number | undefined,
    excludeMessageId?: number,
    afterMessageId?: number,
    chainRootId?: number
  ): TelegramRecentMessage[] {
    const list = this.perBot.get(telegramBotId)?.get(ringKey(chatId, topicId)) ?? []
    return list.filter(
      (m) =>
        (excludeMessageId === undefined || m.messageId !== excludeMessageId) &&
        (afterMessageId === undefined || m.messageId > afterMessageId) &&
        (chainRootId === undefined || m.chainRootId === chainRootId)
    )
  }

  findMessage(botId: string, chatId: number, topicId: number | undefined, messageId: number) {
    const list = this.perBot.get(botId)?.get(ringKey(chatId, topicId))
    return list?.find((m) => m.messageId === messageId && !m.migrated) ?? null
  }

  readContextItems(
    telegramBotId: string,
    chatId: number,
    topicId: number | undefined,
    excludeMessageId: number | undefined,
    bot: Pick<Bot, 'members'>,
    ownerUserId: string | null | undefined,
    afterMessageId?: number,
    chainRootId?: number,
    /** A topic, not reopened: a note only when messages did not fit, none after a restart. */
    following = false,
    /** Handed over in full as the quoted message. */
    quotedId?: number
  ): ConnectorContextItem[] {
    const list = this.perBot.get(telegramBotId)?.get(ringKey(chatId, topicId)) ?? []
    const chatStr = String(chatId)
    // An album keeps its first item's ID but is handled after messages sent between its items.
    const newer = following
      ? list
          .slice(list.findIndex((m) => m.messageId === afterMessageId) + 1)
          .filter((m) => m.messageId !== excludeMessageId)
      : this.readExcluding(
          telegramBotId,
          chatId,
          topicId,
          excludeMessageId,
          afterMessageId,
          chainRootId
        )
    const unquoted = newer.filter((m) => m.messageId !== quotedId)
    const items: ConnectorContextItem[] = unquoted.map((m) => {
      const { noAccess } = quotedAuthorAccess(
        bot,
        'telegram',
        telegramBotId,
        ownerUserId,
        chatStr,
        { id: m.senderId, fromBot: m.fromBot ?? false }
      )
      const mayAsk = !noAccess
      const files = m.attachments?.length
        ? telegramFileLines(
            m.attachments,
            !m.migrated && mayAsk
              ? formatTelegramMessageRef(telegramBotId, chatId, m.messageId, topicId)
              : null
          )
        : ''
      return localConnectorContextItem(
        {
          userId: m.senderId,
          // The agent's prompt shows this ending; a bot's own name can't remove it.
          name: m.fromBot ? `${m.senderName} (bot)` : m.senderName,
          text: [m.text, files].filter(Boolean).join('\n\n')
        },
        mayAsk ? 'member' : null
      )
    })
    const kept = new Set(list.map((m) => m.messageId))
    if (following) {
      const before = newer.flatMap(({ previousIds: ids = [] }) =>
        afterMessageId ? ids.slice(ids.indexOf(afterMessageId) + 1) : ids
      )
      if (before.some((id) => id !== quotedId && !kept.has(id))) {
        items.unshift({ kind: 'more' })
      }
    } else if (afterMessageId !== undefined && !kept.has(afterMessageId)) {
      items.unshift({ kind: 'unreadable' })
    }
    return items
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
        moved.push([
          `${newChatId}:${key.slice(prefix.length)}`,
          list.map((m) => ({ ...m, migrated: true as const }))
        ])
        rings.delete(key)
      }
    }
    for (const [nextKey, list] of moved) {
      rings.set(nextKey, list)
    }
  }

  clearBot(telegramBotId: string): void {
    this.perBot.delete(telegramBotId)
  }

  ringCount(telegramBotId: string): number {
    return this.perBot.get(telegramBotId)?.size ?? 0
  }
}
