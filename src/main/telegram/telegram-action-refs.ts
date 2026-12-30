// Canonical Telegram ref parsing/formatting, waking-target guard, outbound post, and error mapping.
import { botTelegramHandle, type Bot } from '../../shared/bot-types'
import type {
  ConnectorActionArgs,
  ConnectorActionResponse
} from '../../shared/connector-action-contract'
import {
  abortedLocalAction,
  resolveLocalActionHost,
  USE_REPLY_REFUSAL,
  type LocalActionContext,
  type LocalChatActionRuntime
} from '../local-connectors/chat-actions'
import type { SentPost } from '../external-conversations/external-conversation-types'
import {
  parseTelegramConversationExternalId,
  telegramConversationExternalId
} from './telegram-addressing'
import { noteTelegramPost } from './telegram-own-posts'
import { TelegramApiError, type TelegramMessage } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import {
  markdownToTelegramHtml,
  stripTelegramHtml,
  TELEGRAM_MAX_MESSAGE_CHARS
} from './telegram-format'
import type { TelegramHostService } from './telegram-host-service'

export type ParsedTelegramRef =
  | { kind: 'workspace'; telegramBotId: string }
  | { kind: 'chat'; telegramBotId: string; chatId: number }
  | { kind: 'message'; telegramBotId: string; chatId: number; threadId?: number; messageId: number }

export type PostableTelegramRef = Exclude<ParsedTelegramRef, { kind: 'workspace' }>

const BOT_ID_RE = /^[1-9]\d{0,19}$/
const SIGNED_ID_RE = /^-?[1-9]\d{0,15}$/
const POS_ID_RE = /^[1-9]\d{0,15}$/

const parseId = (raw: string | undefined, re: RegExp): number | null => {
  if (!raw || !re.test(raw)) {
    return null
  }
  const n = Number(raw)
  return Number.isSafeInteger(n) ? n : null
}

/** Parses `telegram:<botId>:workspace`, `chat`, `chat:msg`, or `chat:thread:msg`. */
export function parseTelegramRef(raw: string): ParsedTelegramRef | null {
  const parts = raw.trim().split(':')
  const [prefix, botId, third, fourth, fifth] = parts
  if (prefix !== 'telegram' || !botId || !BOT_ID_RE.test(botId)) {
    return null
  }
  if (parts.length === 3 && third === 'workspace') {
    return { kind: 'workspace', telegramBotId: botId }
  }
  const chatId = parseId(third, SIGNED_ID_RE)
  if (chatId === null) {
    return null
  }
  if (parts.length === 3) {
    return { kind: 'chat', telegramBotId: botId, chatId }
  }
  if (parts.length === 4) {
    const messageId = parseId(fourth, POS_ID_RE)
    return messageId === null ? null : { kind: 'message', telegramBotId: botId, chatId, messageId }
  }
  if (parts.length === 5) {
    const threadId = parseId(fourth, POS_ID_RE)
    const messageId = parseId(fifth, POS_ID_RE)
    return threadId === null || messageId === null
      ? null
      : { kind: 'message', telegramBotId: botId, chatId, threadId, messageId }
  }
  return null
}

/** Its group has a new id, where the numbers of messages begin again. */
type LeftTelegramMessage = { kind: 'left'; telegramBotId: string }

/** The one way in for a ref that a person, an assistant or a rule has: an older one of a group leads
 *  to the same group under the id it has now, an older one of a message nowhere. */
export function readTelegramRef(
  { stateStore }: Pick<TelegramHostService, 'stateStore'>,
  raw: string
): ParsedTelegramRef | LeftTelegramMessage | null {
  const ref = parseTelegramRef(raw)
  if (!ref || ref.kind === 'workspace') {
    return ref
  }
  const chatId = stateStore.chatIdNow(ref.telegramBotId, ref.chatId)
  if (chatId === ref.chatId) {
    return ref
  }
  return ref.kind === 'chat'
    ? { ...ref, chatId }
    : { kind: 'left', telegramBotId: ref.telegramBotId }
}

export const formatTelegramWorkspaceRef = (botId: string) => `telegram:${botId}:workspace`
export const formatTelegramChatRef = (botId: string, chatId: number) =>
  `telegram:${botId}:${chatId}`
export const formatTelegramMessageRef = (
  botId: string,
  chatId: number,
  messageId: number,
  threadId?: number
) => `telegram:${botId}:${chatId}${threadId === undefined ? '' : `:${threadId}`}:${messageId}`

/** True when `dest` targets the exact Telegram DM, topic, or reply chain that woke this turn. */
export function isTelegramWakingTarget(
  stateStore: Pick<TelegramHostService['stateStore'], 'findThreadByTopic' | 'findThreadByReply'>,
  dest: PostableTelegramRef,
  wakingTarget: LocalActionContext['wakingTarget']
): boolean {
  if (wakingTarget?.key.source !== 'telegram') {
    return false
  }
  const w = parseTelegramConversationExternalId(wakingTarget.key.externalId)
  if (!w || w.telegramBotId !== dest.telegramBotId || w.chatId !== dest.chatId) {
    return false
  }
  const thread = dest.kind === 'message' ? dest.threadId : undefined
  if (w.kind === 'dm') {
    return thread === undefined
  }
  if (w.kind === 'topic') {
    return (
      thread === w.threadId ||
      (dest.kind === 'message' &&
        thread === undefined &&
        w.threadId !== undefined &&
        Boolean(
          stateStore
            .findThreadByTopic(w.telegramBotId, w.chatId, w.threadId)
            ?.messageIds.includes(dest.messageId)
        ))
    )
  }
  return (
    dest.kind === 'message' &&
    (dest.messageId === w.rootMessageId ||
      stateStore.findThreadByReply(w.telegramBotId, w.chatId, dest.messageId)?.conversationId ===
        wakingTarget.key.externalId)
  )
}

export const telegramGroupLeft = (who: string) =>
  `This bot is no longer in ${who}. Ask someone to add it back to the group. Nothing sent.`

export const TELEGRAM_REPLY_GONE =
  'The message you tried to reply to no longer exists in Telegram. Nothing sent.'

const CLIENT_ERRORS: readonly [RegExp, string, (who: string) => string][] = [
  [
    /chat not found|can'?t initiate conversation|bot was blocked|user is deactivated/i,
    'refused',
    (w) => `${w} can't be messaged yet: they must message this bot in Telegram first. Nothing sent.`
  ],
  [
    /message to be replied not found|reply message not found|replied message not found/i,
    'not_found',
    () => TELEGRAM_REPLY_GONE
  ],
  [
    /bot was kicked|bot is not a member|group chat was deleted/i,
    'no_permission',
    telegramGroupLeft
  ],
  [
    /not enough rights|have no rights|chat_write_forbidden|need administrator rights/i,
    'no_permission',
    (w) => `This bot can't post in ${w}: it lacks permission there. Nothing sent.`
  ]
]

/** Maps Telegram Bot API send failures to plain-language refusals without leaking tokens. */
export function mapTelegramActionError(
  error: unknown,
  label?: string
): Extract<ConnectorActionResponse, { ok: false }> {
  const who = label || 'that Telegram chat'
  const err = (refusal: string, message: string) => ({ ok: false as const, refusal, message })
  if (error instanceof TelegramApiError) {
    if (error.kind === 'rate_limit') {
      const wait = error.retryAfterSec ? ` Try again in ${error.retryAfterSec}s.` : ''
      return err('rate_limited', `Telegram rate-limited this request. Nothing sent.${wait}`)
    }
    if (error.kind === 'unauthorized') {
      return err(
        'no_permission',
        "Telegram rejected this bot's token. Ask your owner to reconnect it under Connectors → Telegram. Nothing sent."
      )
    }
    if (error.httpStatus >= 400 && error.httpStatus < 500 && error.httpStatus !== 408) {
      const hit = CLIENT_ERRORS.find(([re]) => re.test(error.description))
      return hit
        ? err(hit[1], hit[2](who))
        : err(
            'refused',
            `Telegram refused to post to ${who}: ${error.description.replace(/\.$/, '')}. Nothing sent.`
          )
    }
  }
  return err(
    'post_uncertain',
    `Telegram didn't finish answering, so the post to ${who} may have gone through. Check the chat before trying again.`
  )
}

export type TelegramActionHost = Pick<
  TelegramHostService,
  'getClient' | 'getCredential' | 'toStatus' | 'stateStore' | 'recentContext'
>

const isTelegramHost = (v: unknown): v is TelegramActionHost =>
  typeof v === 'object' &&
  v !== null &&
  'getClient' in v &&
  'getCredential' in v &&
  'toStatus' in v &&
  'stateStore' in v &&
  'recentContext' in v

export const resolveTelegramHost = (runtime: LocalChatActionRuntime) =>
  resolveLocalActionHost(
    runtime.parts.bots.telegramHost,
    runtime.parts.bots.telegramHostLifecycle,
    isTelegramHost
  )

/** What is wrong with a link, from the state its card shows; null while it works or reconnects. */
export function telegramLinkProblem(host: TelegramActionHost | null, bot: Bot, id: string) {
  const cred = host?.getCredential(id)
  const live = host?.getClient(id) && cred?.botId === bot.id ? host.toStatus(cred) : null
  const handle = live && botTelegramHandle(live)
  if (live?.pollState === 'auth_error') {
    const text = `Telegram rejected the token for ${handle}. Ask your owner to reconnect it under Connectors → Telegram.`
    return { dead: true, text }
  }
  if (!live?.ownerTelegramUserId) {
    return { dead: true }
  }
  const text = `${handle} can send but not receive: another app, computer or webhook gets its messages. Ask your owner to stop it, then click Retry under Connectors → Telegram.`
  return live.pollState === 'conflict' ? { text } : null
}

type TelegramPostState = Pick<
  TelegramHostService['stateStore'],
  'findThreadByTopic' | 'findThreadByReply' | 'addMessageToThread' | 'rememberPost'
>

/** Keeps a sent message in the reply chain it answers, notes its words in that chat, and names it
 *  for the bot. */
export async function telegramActionPosted(
  stateStore: TelegramPostState,
  { label }: { label: string },
  dest: PostableTelegramRef,
  sent: TelegramMessage,
  words?: Omit<SentPost, 'id'>
): Promise<ConnectorActionResponse> {
  const { telegramBotId, chatId } = dest
  const chain =
    dest.kind === 'message'
      ? stateStore.findThreadByReply(telegramBotId, chatId, dest.messageId)
      : null
  if (chain) {
    await stateStore
      .addMessageToThread(telegramBotId, chain.conversationId, sent.message_id)
      .catch(() => undefined)
  }
  const destThread = dest.kind === 'message' ? dest.threadId : undefined
  const threadId = sent.is_topic_message === true ? sent.message_thread_id : destThread
  const ref = formatTelegramMessageRef(telegramBotId, chatId, sent.message_id, threadId)
  if (words) {
    const kind = threadId === undefined ? 'dm' : 'topic'
    // A group's post belongs to its reply chain or topic, never to the whole group.
    const externalId =
      chain?.conversationId ??
      telegramConversationExternalId({ telegramBotId, chatId, kind, threadId })
    await noteTelegramPost(stateStore, externalId, sent.message_id, { ...words, id: ref })
  }
  return { ok: true, result: { target: { ref, label } } }
}

/** Validates text, enforces waking-conversation refusal, and posts one message to Telegram. */
export async function sendTelegramActionPost(
  stateStore: TelegramPostState,
  entry: { client: TelegramBotApiClient; label: string },
  dest: PostableTelegramRef,
  args: ConnectorActionArgs,
  context: LocalActionContext
): Promise<ConnectorActionResponse> {
  if (isTelegramWakingTarget(stateStore, dest, context.wakingTarget)) {
    return { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
  }
  const rawText = args.text?.trim()
  if (!rawText) {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: 'Pass message text to post. Nothing sent.'
    }
  }
  const html = rawText.length <= TELEGRAM_MAX_MESSAGE_CHARS ? markdownToTelegramHtml(rawText) : ''
  const plainFallback = html ? stripTelegramHtml(html) : ''
  if (
    rawText.length > TELEGRAM_MAX_MESSAGE_CHARS ||
    plainFallback.length > TELEGRAM_MAX_MESSAGE_CHARS
  ) {
    const n = rawText.length > TELEGRAM_MAX_MESSAGE_CHARS ? rawText.length : plainFallback.length
    return {
      ok: false,
      refusal: 'invalid_args',
      message: `A Telegram message takes up to ${TELEGRAM_MAX_MESSAGE_CHARS} characters; this has ${n}. Split it into several posts. Nothing sent.`
    }
  }
  if (!plainFallback) {
    return { ok: false, refusal: 'invalid_args', message: 'The text is empty. Nothing sent.' }
  }
  const aborted = abortedLocalAction(context.signal)
  if (aborted) {
    return aborted
  }
  try {
    // No signal: aborting a request already sent can't unsend it, and would lose its reply chain below.
    const sent = await entry.client.sendMessageWithHtmlFallback({
      chatId: dest.chatId,
      html,
      plainFallback,
      messageThreadId: dest.kind === 'message' ? dest.threadId : undefined,
      replyToMessageId: dest.kind === 'message' ? dest.messageId : undefined,
      explicitReply: dest.kind === 'message',
      disableWebPagePreview: true
    })
    return await telegramActionPosted(stateStore, entry, dest, sent, {
      botId: context.bot.id,
      text: plainFallback,
      at: Date.now(),
      from: context.sessionId
    })
  } catch (error) {
    return mapTelegramActionError(error, entry.label)
  }
}
