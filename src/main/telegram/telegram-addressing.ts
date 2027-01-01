// Conversation ID helpers, routing decision types, and Telegram addressing/callback helpers.
import { claimedGreeting } from '../local-connectors/claim-codes'
import type { Bot } from '#shared/bot-types'
import type { ConnectorContextItem } from '#shared/connectors/connector-cloud-contract'
import { escapeRegex } from '#shared/text/regex-escaping'
import type { OwnerPlaceTarget } from '../local-connectors/admission'
import type {
  TelegramCallbackQuery,
  TelegramChatType,
  TelegramMessage,
  TelegramMessageEntity
} from './telegram-api-types'
import type { TelegramBotCredential } from './telegram-credential-store'

export const telegramReplyAccount = (id: string): string => `telegram:${id}`

export type TelegramBotRef = Pick<
  TelegramBotCredential,
  'telegramBotId' | 'botId' | 'botUsername' | 'ownerUserId' | 'installationId'
>

export const toTelegramBotRef = (c: TelegramBotCredential): TelegramBotRef => ({
  telegramBotId: c.telegramBotId,
  botId: c.botId,
  botUsername: c.botUsername,
  ownerUserId: c.ownerUserId,
  ...(c.installationId ? { installationId: c.installationId } : {})
})

export type TelegramConversationTarget = {
  telegramBotId: string
  chatId: number
  kind: 'dm' | 'topic' | 'chain'
  /** The forum topic to post in; a reply chain can be inside one too. */
  threadId?: number
  rootMessageId?: number
}

export type TelegramRoutedMessage = {
  kind: 'message'
  bot: Bot
  botRef: TelegramBotRef
  message: TelegramMessage
  externalId: string
  target: TelegramConversationTarget
  text: string
  senderId: string
  senderName: string
  role: 'owner' | 'member'
  isDm: boolean
  isNewThread: boolean
  context: ConnectorContextItem[]
  /** The name its private topic gets from this, its first message. */
  topicName?: string
  /** Set for a button's label: which reply of the bot it answers. */
  choiceNote?: string
}

/** Whether the chat has the message; `unknown` when it may, so it is never sent again. */
export type TelegramDispatchOutcome = 'taken' | 'refused' | 'unknown'

export type TelegramRoutedCallback = {
  kind: 'callback'
  botRef: TelegramBotRef
  bot: Bot
  query: TelegramCallbackQuery
  action: 'stop' | 'prompt' | 'choice'
  token: string
  optionIndex?: number
  senderId: string
  senderName: string
  role: 'owner' | 'member' | 'unauthorized'
}

export type TelegramRouteDecision =
  | { kind: 'ignore' }
  | TelegramRoutedMessage
  | TelegramRoutedCallback
  | {
      kind: 'notice'
      botRef: TelegramBotRef
      chatId: number
      chatType?: TelegramChatType
      messageThreadId?: number
      replyToMessageId?: number
      text: string
      /** Lets the next message try again when this notice could not be sent. */
      unsent?: () => void
    }

export function isPrivateTelegramChatId(chatId: number | string): boolean {
  if (typeof chatId === 'number') {
    return Number.isSafeInteger(chatId) && chatId > 0
  }
  const trimmed = chatId.trim()
  if (!/^[+-]?\d+$/.test(trimmed)) {
    return false
  }
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) && parsed > 0
}

export function telegramConversationExternalId(t: TelegramConversationTarget): string {
  const base = `telegram:${t.telegramBotId}:${t.chatId}:${t.kind}`
  if (t.kind === 'dm') {
    return base
  }
  // A chain inside a topic names it too: its saved thread may be gone when the chat posts again.
  return t.kind === 'topic'
    ? `${base}:${t.threadId ?? 0}`
    : `${base}:${t.rootMessageId ?? 0}${t.threadId === undefined ? '' : `:${t.threadId}`}`
}

/** Resolves the most recently used paired owner DM destination for proactive Telegram posts. */
export async function resolveTelegramOwnerPlace(
  botsCache: ReadonlyMap<string, TelegramBotCredential>,
  credentialStore: { listBots(): Promise<readonly TelegramBotCredential[]> },
  stateStore: {
    listPeople(telegramBotId: string): readonly { userId: string; lastSeenAt: number }[]
  },
  botId: string
): Promise<OwnerPlaceTarget | null> {
  const byId = new Map<string, TelegramBotCredential>()
  const eligible = (c: TelegramBotCredential) =>
    c.botId === botId && Boolean(c.ownerUserId && isPrivateTelegramChatId(c.ownerUserId))
  for (const cred of botsCache.values()) {
    if (eligible(cred)) {
      byId.set(cred.telegramBotId, cred)
    }
  }
  for (const cred of await credentialStore.listBots().catch(() => [])) {
    if (eligible(cred) && !byId.has(cred.telegramBotId)) {
      byId.set(cred.telegramBotId, cred)
    }
  }
  let best: OwnerPlaceTarget | null = null
  for (const cred of byId.values()) {
    const lastUsedAt =
      stateStore.listPeople(cred.telegramBotId).find((p) => p.userId === cred.ownerUserId)
        ?.lastSeenAt ?? 0
    if (!best || lastUsedAt > best.lastUsedAt) {
      best = {
        source: 'telegram',
        externalId: telegramConversationExternalId({
          telegramBotId: cred.telegramBotId,
          chatId: Number(cred.ownerUserId!),
          kind: 'dm'
        }),
        label: 'your Telegram DM',
        lastUsedAt
      }
    }
  }
  return best
}

export function parseTelegramConversationExternalId(id: string): TelegramConversationTarget | null {
  const [prefix, telegramBotId, chatRaw, kind, refRaw, topicRaw] = id.split(':')
  const chatId = Number(chatRaw)
  if (prefix !== 'telegram' || !telegramBotId || !Number.isFinite(chatId)) {
    return null
  }
  if (kind === 'dm') {
    return { telegramBotId, chatId, kind: 'dm' }
  }
  const ref = Number(refRaw)
  return !Number.isFinite(ref)
    ? null
    : kind === 'topic'
      ? { telegramBotId, chatId, kind: 'topic', threadId: ref }
      : kind === 'chain'
        ? {
            telegramBotId,
            chatId,
            kind: 'chain',
            rootMessageId: ref,
            ...(Number(topicRaw) ? { threadId: Number(topicRaw) } : {})
          }
        : null
}

export function displayNameOf(u?: { first_name: string; last_name?: string; username?: string }) {
  const full = u ? [u.first_name, u.last_name].filter(Boolean).join(' ').trim() : ''
  return full || (u?.username ? `@${u.username}` : 'Someone')
}

export function getRealReply(msg: TelegramMessage) {
  const r = msg.reply_to_message
  if (!r) {
    return undefined
  }
  const forumRoot =
    msg.is_topic_message === true &&
    msg.message_thread_id !== undefined &&
    r.message_id === msg.message_thread_id
  return forumRoot ? undefined : r
}

function isCodeEntity({ type }: TelegramMessageEntity): boolean {
  return type === 'code' || type === 'pre'
}

function codeCoversOffset(code: readonly TelegramMessageEntity[], at: number): boolean {
  return code.some(({ offset, length }) => at >= offset && at < offset + length)
}

function maskCodeAtSigns(text: string, entities: readonly TelegramMessageEntity[]): string {
  const code = entities.filter(isCodeEntity).sort((a, b) => a.offset - b.offset)
  let masked = ''
  let from = 0
  for (const { offset, length } of code) {
    const start = Math.max(from, offset)
    const end = offset + length
    if (end <= start) {
      continue
    }
    // Punctuation preserves mention boundaries and keeps the original UTF-16 offsets.
    masked += text.slice(from, start) + text.slice(start, end).replaceAll('@', '!')
    from = end
  }
  return masked + text.slice(from)
}

export function isBotAddressed(msg: TelegramMessage, botId: string, username: string) {
  if (String(getRealReply(msg)?.from?.id ?? '') === botId) {
    return true
  }
  // Somebody else's words address no one here.
  if (msg.forward_origin) {
    return false
  }
  const target = `@${username.toLowerCase()}`
  // `/@bot` is a link path; a real mention after a slash has its own entity.
  const mentionRe = new RegExp(
    `(?:^|[^a-z0-9_/]|(?<!\\S)/[a-z0-9_]+)${escapeRegex(target)}(?![a-z0-9_])`
  )
  // Album entity offsets refer to each original caption.
  return (msg.album ?? [msg]).some((item) => {
    const text = item.text ?? item.caption ?? ''
    if (!text.includes('@')) {
      return false
    }
    const entities = item.entities ?? item.caption_entities ?? []
    const byEntity = entities.some(({ type, offset, length }) => {
      if (type !== 'mention' && type !== 'bot_command') {
        return false
      }
      const value = text.slice(offset, offset + length).toLowerCase()
      return type === 'mention' ? value === target : value.endsWith(target)
    })
    return byEntity || mentionRe.test(maskCodeAtSigns(text, entities).toLowerCase())
  })
}

export function addressesOther(msg: TelegramMessage, botId: string, username: string) {
  const from = getRealReply(msg)?.from
  if (from && String(from.id) !== botId) {
    return true
  }
  if (msg.forward_origin) {
    return false
  }
  // A folded album opens with its first caption, but keeps only its first item's entities.
  const opening = msg.album?.find((item) => item.caption?.trim()) ?? msg
  const text = opening.text ?? opening.caption ?? ''
  const trimmed = text.trimStart()
  const offset = text.length - trimmed.length
  const entities = opening.entities ?? opening.caption_entities
  // A person without a @username is mentioned by name.
  const byName = entities?.find((e) => e.type === 'text_mention' && e.offset === offset)
  if (byName) {
    return String(byName.user?.id) !== botId
  }
  let target = /^@(\w+)/.exec(trimmed)?.[1]
  if (target && entities && codeCoversOffset(entities.filter(isCodeEntity), offset)) {
    return false
  }
  if (trimmed.startsWith('/')) {
    if (entities) {
      const command = entities.find((e) => e.type === 'bot_command' && e.offset === offset)
      if (!command) {
        return false
      }
      target = /@(\w+)$/.exec(trimmed.slice(0, command.length))?.[1]
    } else {
      target = /^\/[a-z0-9_]{1,32}@([a-z0-9_]+bot)(?=\s|$)/i.exec(trimmed)?.[1]
    }
  }
  return Boolean(target && target.toLowerCase() !== username.toLowerCase())
}

/** Where a text names the bot to address it; inside code or a link, the name is content. */
export function findStrippableMentions(
  text: string,
  username: string,
  entities: readonly TelegramMessageEntity[] = []
): { at: number; end: number }[] {
  const mentionRe = new RegExp(
    // Telegram writes the bot onto a command picked in a group: `/compact@bot`.
    `(?:(?<![a-z0-9_/])|(?<=^\\s*/(?:new|compact)))@${escapeRegex(username)}(?![a-z0-9_])(?<!://\\S*)`,
    'gi'
  )
  const code = entities.filter(isCodeEntity)
  return Array.from(text.matchAll(mentionRe), ({ 0: mention, index }) => ({
    at: index,
    end: index + mention.length
  })).filter(({ at }) => !codeCoversOffset(code, at))
}

export function stripMention(
  text: string,
  username: string,
  entities?: readonly TelegramMessageEntity[]
) {
  let out = ''
  let from = 0
  for (const { at, end } of findStrippableMentions(text, username, entities)) {
    out += text.slice(from, at)
    from = end
  }
  return (out + text.slice(from)).trim()
}

/** Whether a message's text says anything but the assistant's own name. */
export function hasWordsOfItsOwn(
  msg: TelegramMessage,
  { telegramBotId, botUsername }: Pick<TelegramBotRef, 'telegramBotId' | 'botUsername'>
): boolean {
  let text = msg.text ?? msg.caption ?? ''
  const entities = msg.entities ?? msg.caption_entities ?? []
  for (const { type, user, offset, length } of entities) {
    if (type === 'text_mention' && String(user?.id) === telegramBotId) {
      text = text.slice(0, offset) + ' '.repeat(length) + text.slice(offset + length)
    }
  }
  return Boolean(stripMention(text, botUsername, entities))
}

export function parseTelegramCallbackDecision(
  botRef: TelegramBotRef,
  bot: Bot,
  query: TelegramCallbackQuery,
  role: 'owner' | 'member' | 'unauthorized'
): TelegramRouteDecision {
  if (query.from.is_bot || String(query.from.id) === botRef.telegramBotId) {
    return { kind: 'ignore' }
  }
  const data = query.data ?? ''
  const base = {
    kind: 'callback' as const,
    botRef,
    bot,
    query,
    senderId: String(query.from.id),
    senderName: displayNameOf(query.from),
    role
  }
  if (data.startsWith('s:')) {
    return { ...base, action: 'stop', token: data.slice(2) }
  }
  const [prefix, token, idxRaw] = data.split(':')
  const optionIndex = Number(idxRaw)
  const action = prefix === 'p' ? 'prompt' : prefix === 'c' ? 'choice' : null
  return action && token && Number.isInteger(optionIndex) && optionIndex >= 0
    ? { ...base, action, token, optionIndex }
    : { kind: 'ignore' }
}

export const telegramGreetingNotice = (
  botRef: TelegramBotRef,
  chatId: number,
  name: string,
  botName: string,
  messageThreadId?: number
): TelegramRouteDecision => ({
  kind: 'notice',
  botRef,
  chatId,
  ...(messageThreadId !== undefined ? { messageThreadId } : {}),
  text: claimedGreeting(name, botName)
})

export const telegramTurnAwayNotice = (
  botRef: TelegramBotRef,
  msg: TelegramMessage,
  text: string,
  unsent: () => void,
  messageThreadId?: number
): TelegramRouteDecision => ({
  kind: 'notice',
  botRef,
  chatId: msg.chat.id,
  chatType: msg.chat.type,
  messageThreadId,
  replyToMessageId: msg.message_id,
  text,
  unsent
})

export const telegramGroupBinding = (
  telegramBotId: string,
  botId: string,
  msg: TelegramMessage,
  topicId: number | undefined,
  bound: { conversationId: string; rootMessageId?: number } | null,
  now: number,
  /** A new one is its own reply chain, though it is in a topic. */
  asChain = false
) => {
  const itemIds = (msg.album ?? [msg]).map((m) => m.message_id)
  const rootMessageId = bound?.rootMessageId ?? msg.message_id
  // An existing thread keeps its id, and so its chat, whatever topic this message reports.
  const target: TelegramConversationTarget =
    (bound && parseTelegramConversationExternalId(bound.conversationId)) ??
    (topicId !== undefined && !asChain
      ? { telegramBotId, chatId: msg.chat.id, kind: 'topic', threadId: topicId }
      : { telegramBotId, chatId: msg.chat.id, kind: 'chain', rootMessageId, threadId: topicId })
  const externalId = telegramConversationExternalId(target)
  const { id: chatId } = msg.chat
  return {
    target,
    externalId,
    itemIds,
    place: {
      kind: 'group' as const,
      chatId: String(chatId),
      threadId: bound?.conversationId,
      externalId
    },
    thread: {
      conversationId: externalId,
      botId,
      chatId,
      kind: target.kind,
      threadId: target.threadId,
      rootMessageId: target.rootMessageId,
      messageIds: [...new Set([rootMessageId, ...itemIds])],
      lastHandledMessageId: msg.message_id,
      updatedAt: now
    }
  }
}
