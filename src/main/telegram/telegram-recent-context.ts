// In-memory bounded ring buffer of recent seen group/topic messages (Telegram has no history API).
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { formatConnectorFileLines } from '../../shared/connectors/connector-file-line'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { localConnectorContextItem } from '../local-connectors/admission'
import { formatTelegramMessageRef } from './telegram-action-refs'
import type { TelegramMessage } from './telegram-api-types'
import { listTelegramAttachments, type TelegramAttachmentEntry } from './telegram-media'

export const TELEGRAM_RECENT_CONTEXT_MAX_MESSAGES = 20
export const TELEGRAM_RECENT_CONTEXT_MAX_RINGS = 256
export const TELEGRAM_RECENT_CONTEXT_MAX_CHARS = 1000

export type TelegramRecentMessage = {
  messageId: number
  senderId: string
  senderName: string
  text: string
  attachments?: readonly TelegramAttachmentEntry[]
  migratedFromChatId?: number
  timestampSec: number
}

function ringKey(chatId: number, topicId?: number): string {
  return `${chatId}:${topicId ?? 0}`
}

export const clipTelegramContextText = (raw: string): string => {
  const text = raw.trim()
  return text.length > TELEGRAM_RECENT_CONTEXT_MAX_CHARS
    ? `${sliceAtCodeUnitLimit(text, TELEGRAM_RECENT_CONTEXT_MAX_CHARS - 1)}…`
    : text
}

export const telegramForumTopicId = (msg: TelegramMessage): number | undefined =>
  msg.chat.is_forum && msg.is_topic_message === true && msg.message_thread_id !== 1
    ? msg.message_thread_id || undefined
    : undefined

export const formatTelegramRecentFiles = (
  attachments: readonly TelegramAttachmentEntry[],
  ref: string | null
): string =>
  formatConnectorFileLines(
    attachments.map(({ id, kind, name, mimeType: type }) => ({ id, kind, name, type })),
    ref,
    'telegram'
  )

export const formatTelegramTeammateText = (
  rawText: string,
  attachments: readonly TelegramAttachmentEntry[],
  ref: string | null = null
): string | null =>
  attachments.length > 0
    ? [clipTelegramContextText(rawText), formatTelegramRecentFiles(attachments, ref)]
        .filter(Boolean)
        .join('\n\n')
    : rawText || null

export class TelegramRecentContext {
  private readonly perBot = new Map<string, Map<string, TelegramRecentMessage[]>>()
  private readonly migratedChats = new Map<string, Map<number, number>>()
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
    const text = clipTelegramContextText(entry.text)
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
    const clipped: TelegramRecentMessage = { ...entry, text, attachments }
    const next = [
      ...existing.filter(
        (m) => m.messageId !== clipped.messageId || m.migratedFromChatId !== undefined
      ),
      clipped
    ].slice(-this.maxMessages)
    rings.set(key, next)
    while (rings.size > this.maxRings) {
      const oldestKey = rings.keys().next().value
      if (oldestKey === undefined) {
        break
      }
      rings.delete(oldestKey)
    }
  }

  /** Updates an already-buffered group/topic message in place on `edited_message` without reordering. */
  updateEdited(
    botId: string,
    msg: TelegramMessage,
    isIgnored: (author: { id: string; fromBot: boolean }) => boolean
  ): void {
    const from = msg.from
    if (
      (msg.chat.type !== 'group' && msg.chat.type !== 'supergroup') ||
      !from ||
      isIgnored({ id: String(from.id), fromBot: from.is_bot })
    ) {
      return
    }
    const list = this.perBot.get(botId)?.get(ringKey(msg.chat.id, telegramForumTopicId(msg)))
    const idx = list
      ? list.findIndex((m) => m.messageId === msg.message_id && m.migratedFromChatId === undefined)
      : -1
    if (!list || idx === -1) {
      return
    }
    const text = clipTelegramContextText(msg.text ?? msg.caption ?? '')
    const raw = listTelegramAttachments(msg)
    const attachments = raw.length ? raw : undefined
    if (!text && !attachments) {
      list.splice(idx, 1)
    } else {
      list[idx] = { ...list[idx]!, text, attachments }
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
      : list.filter((m) => m.messageId !== excludeMessageId || m.migratedFromChatId !== undefined)
  }

  findMessage(botId: string, chatId: number, topicId: number | undefined, messageId: number) {
    const rings = this.perBot.get(botId)
    const directList = rings?.get(ringKey(chatId, topicId))
    const direct =
      directList?.find((m) => m.messageId === messageId && m.migratedFromChatId === undefined) ??
      directList?.find((m) => m.messageId === messageId)
    if (direct) {
      return { message: direct, authChatIds: [chatId] }
    }
    const migrated = this.migratedChats.get(botId)?.get(chatId)
    const moved =
      migrated === undefined
        ? undefined
        : rings
            ?.get(ringKey(migrated, topicId))
            ?.find((m) => m.messageId === messageId && m.migratedFromChatId === chatId)
    return moved && migrated !== undefined
      ? { message: moved, authChatIds: [chatId, migrated] }
      : null
  }

  readContextItems(
    telegramBotId: string,
    chatId: number,
    topicId: number | undefined,
    excludeMessageId: number | undefined,
    roleOf: (senderId: string) => 'owner' | 'member' | null,
    canDownloadOf: (senderId: string) => boolean = (id) => roleOf(id) !== null
  ): ConnectorContextItem[] {
    return this.readExcluding(telegramBotId, chatId, topicId, excludeMessageId).map((m) => {
      const ref =
        m.attachments?.length && canDownloadOf(m.senderId)
          ? formatTelegramMessageRef(
              telegramBotId,
              m.migratedFromChatId ?? chatId,
              m.messageId,
              topicId
            )
          : null
      const files = m.attachments?.length ? formatTelegramRecentFiles(m.attachments, ref) : ''
      const text = [m.text, files].filter(Boolean).join('\n\n')
      return localConnectorContextItem(
        { userId: m.senderId, name: m.senderName, text },
        roleOf(m.senderId)
      )
    })
  }

  migrateChat(telegramBotId: string, oldChatId: number, newChatId: number): void {
    const rings = this.perBot.get(telegramBotId)
    if (!rings) {
      return
    }
    const migrations = this.migratedChats.get(telegramBotId) ?? new Map<number, number>()
    migrations.set(oldChatId, newChatId)
    this.migratedChats.set(telegramBotId, migrations)
    const prefix = `${oldChatId}:`
    const moved: [string, TelegramRecentMessage[]][] = []
    for (const [key, list] of rings.entries()) {
      if (key.startsWith(prefix)) {
        moved.push([`${newChatId}:${key.slice(prefix.length)}`, list])
        rings.delete(key)
      }
    }
    for (const [nextKey, list] of moved) {
      const tagged = list.map((m) => ({
        ...m,
        migratedFromChatId: m.migratedFromChatId ?? oldChatId
      }))
      rings.set(nextKey, [...tagged, ...(rings.get(nextKey) ?? [])].slice(-this.maxMessages))
    }
  }

  clearBot(telegramBotId: string): void {
    this.perBot.delete(telegramBotId)
    this.migratedChats.delete(telegramBotId)
  }

  ringCount(telegramBotId: string): number {
    return this.perBot.get(telegramBotId)?.size ?? 0
  }
}
