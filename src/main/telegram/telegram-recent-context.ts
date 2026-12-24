// In-memory bounded ring buffer of recent seen group/topic messages (Telegram has no history API).
import type { Bot } from '../../shared/bot-types'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { formatConnectorFileLines } from '../../shared/connectors/connector-file-line'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { localConnectorContextItem } from '../local-connectors/admission'
import { canIncludeLocalGroupAttachments } from '../local-connectors/sender-role'
import { formatTelegramMessageRef } from './telegram-action-refs'
import type { TelegramMessage } from './telegram-api-types'
import { TELEGRAM_MAX_INBOUND_FILE_BYTES } from './telegram-bot-api'
import { telegramTextWithLinks } from './telegram-linked-text'
import { listTelegramAttachments, type TelegramAttachmentEntry } from './telegram-media'

export const TELEGRAM_RECENT_CONTEXT_MAX_MESSAGES = 20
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
    sender: { id: string; name: string },
    chainRootId?: number
  ): void {
    this.push(telegramBotId, msg.chat.id, topicId, {
      messageId: msg.message_id,
      chainRootId,
      senderId: sender.id,
      senderName: sender.name,
      text: telegramTextWithLinks(msg),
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
    const next = [...kept, clipped].slice(-this.maxMessages)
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
      const mayAsk = canIncludeLocalGroupAttachments(
        bot,
        'telegram',
        telegramBotId,
        ownerUserId,
        chatStr,
        m.senderId
      )
      const files = m.attachments?.length
        ? formatConnectorFileLines(
            m.attachments.map(({ id, kind, name, mimeType: type, sizeBytes = 0 }) => ({
              id,
              kind,
              name,
              type,
              ...(sizeBytes > TELEGRAM_MAX_INBOUND_FILE_BYTES && {
                unavailable: 'over the 20 MB download limit'
              })
            })),
            !m.migrated && mayAsk
              ? formatTelegramMessageRef(telegramBotId, chatId, m.messageId, topicId)
              : null,
            'telegram'
          )
        : ''
      return localConnectorContextItem(
        {
          userId: m.senderId,
          name: m.senderName,
          text: [m.text, files].filter(Boolean).join('\n\n')
        },
        mayAsk ? 'member' : null
      )
    })
    if (!list.some((m) => m.messageId === afterMessageId)) {
      const gone = list[0]?.previousIds ?? []
      const unread = afterMessageId ? gone.slice(gone.indexOf(afterMessageId) + 1) : gone
      if (following && unread.some((id) => id !== quotedId)) {
        items.unshift({ kind: 'more' })
      } else if (!following && afterMessageId !== undefined) {
        items.unshift({ kind: 'unreadable' })
      }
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
