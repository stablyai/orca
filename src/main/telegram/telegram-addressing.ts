// Conversation ID helpers, routing decision types, and Telegram addressing/callback helpers.
import type { Bot } from '../../shared/bot-types'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { escapeRegex } from '../../shared/text/regex-escaping'
import type { OwnerPlaceTarget } from '../local-connectors/admission'
import type {
  TelegramCallbackQuery,
  TelegramChatType,
  TelegramMessage,
  TelegramMessageGenerationStopped,
  TelegramUpdate
} from './telegram-api-types'
import type { TelegramBotCredential } from './telegram-credential-store'

export const telegramReplyAccount = (id: string): string => `telegram:${id}`

export type TelegramBotRef = Pick<
  TelegramBotCredential,
  'telegramBotId' | 'botId' | 'botUsername' | 'ownerUserId'
>

export const toTelegramBotRef = (c: TelegramBotCredential): TelegramBotRef => ({
  telegramBotId: c.telegramBotId,
  botId: c.botId,
  botUsername: c.botUsername,
  ownerUserId: c.ownerUserId
})

export type TelegramConversationTarget = {
  telegramBotId: string
  chatId: number
  kind: 'dm' | 'topic' | 'chain'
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
}

export type TelegramRoutedCallback = {
  kind: 'callback'
  botRef: TelegramBotRef
  bot: Bot
  query: TelegramCallbackQuery
  action: 'stop' | 'prompt'
  token: string
  optionIndex?: number
  senderId: string
  senderName: string
  role: 'owner' | 'member' | 'unauthorized'
}

export type TelegramRoutedDraftStop = {
  kind: 'draft-stop'
  botRef: TelegramBotRef
  bot: Bot
  chatId: number
  messageThreadId?: number
  draftId: number
  senderId: string
  role: 'owner' | 'member'
}

export type TelegramRouteDecision =
  | { kind: 'ignore' }
  | TelegramRoutedMessage
  | TelegramRoutedCallback
  | TelegramRoutedDraftStop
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
  return t.kind === 'dm'
    ? base
    : `${base}:${t.kind === 'topic' ? (t.threadId ?? 0) : (t.rootMessageId ?? 0)}`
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
  const [prefix, telegramBotId, chatRaw, kind, refRaw] = id.split(':')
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
        ? { telegramBotId, chatId, kind: 'chain', rootMessageId: ref }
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

export function isBotAddressed(msg: TelegramMessage, botId: string, username: string) {
  if (String(getRealReply(msg)?.from?.id ?? '') === botId) {
    return true
  }
  const text = msg.text ?? msg.caption ?? ''
  const target = `@${username.toLowerCase()}`
  const byEnt = (msg.entities ?? msg.caption_entities ?? []).some((e) => {
    const s = text.slice(e.offset, e.offset + e.length).toLowerCase()
    return (
      (e.type === 'mention' && s === target) || (e.type === 'bot_command' && s.endsWith(target))
    )
  })
  const mentionRe = new RegExp(
    `(?:^|[^a-z0-9_]|(?<!\\S)/[a-z0-9_]+)${escapeRegex(target)}(?![a-z0-9_])`
  )
  return byEnt || mentionRe.test(text.toLowerCase())
}

export function addressesOther(msg: TelegramMessage, botId: string, username: string) {
  const from = getRealReply(msg)?.from
  if (from && String(from.id) !== botId) {
    return true
  }
  const m = /^@([a-zA-Z0-9_]+)/.exec((msg.text ?? msg.caption ?? '').trimStart())
  return Boolean(m && m[1]!.toLowerCase() !== username.toLowerCase())
}

export function stripMention(text: string, username: string) {
  const esc = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text.replace(new RegExp(`(^|\\s)@${esc}(?=\\s|$|[.,!?:;])`, 'gi'), '$1').trim()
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
  return prefix === 'p' && token && Number.isInteger(optionIndex) && optionIndex >= 0
    ? { ...base, action: 'prompt', token, optionIndex }
    : { kind: 'ignore' }
}

export function parseTelegramDraftStopDecision(
  botRef: TelegramBotRef,
  bot: Bot,
  stopped: TelegramMessageGenerationStopped,
  role: 'owner' | 'member' | null
): TelegramRouteDecision {
  if (stopped.chat.type !== 'private' || !role) {
    return { kind: 'ignore' }
  }
  return {
    kind: 'draft-stop',
    botRef,
    bot,
    chatId: stopped.chat.id,
    ...(stopped.message_thread_id !== undefined
      ? { messageThreadId: stopped.message_thread_id }
      : {}),
    draftId: stopped.draft_id,
    senderId: String(stopped.chat.id),
    role
  }
}

export function routeTelegramInteraction(
  botRef: TelegramBotRef,
  bot: Bot,
  update: Pick<TelegramUpdate, 'callback_query' | 'stopped_message_generation'>,
  roleOf: (senderId: string) => 'owner' | 'member' | null
): TelegramRouteDecision | null {
  if (update.callback_query) {
    const role = roleOf(String(update.callback_query.from.id)) ?? 'unauthorized'
    return parseTelegramCallbackDecision(botRef, bot, update.callback_query, role)
  }
  if (update.stopped_message_generation) {
    const stopped = update.stopped_message_generation
    return parseTelegramDraftStopDecision(botRef, bot, stopped, roleOf(String(stopped.chat.id)))
  }
  return null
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
  text: `Hi ${name}! Send me a message anytime to ask ${botName}.`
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
