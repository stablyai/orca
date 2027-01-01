import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { isPlainRecord } from '../../shared/validation/plain-record'
import { SentPostSchema } from '../external-conversations/external-conversation-types'
import { noteMovedGroup, readMovedGroups, type MovedGroups } from '../local-connectors/moved-groups'
import { parseSentAnswers } from './telegram-answer-progress'

// Serialization/validation helpers for ~/.orca/telegram/state.json.
export const TELEGRAM_SEEN_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_SEEN_MESSAGES_PER_BOT = 5_000
export const MAX_SENT_ANSWERS_PER_BOT = 500
export const MAX_PENDING_STATUS_MESSAGES_PER_BOT = 500

export type TelegramPendingStatusMessage = {
  externalId: string
  chatId: number
  messageId: number
  deliveryIds: string[]
  createdAt: number
}

export type TelegramSentAnswerProgress = {
  chunksSent: number
  posted: boolean
  updatedAt: number
  lastHandledMessageId?: number
  /** The turn's newest post, sent without a sound and not yet followed by one that rings. */
  silentMessageId?: number
}

export type TelegramAnswerProgressWrite = Omit<TelegramSentAnswerProgress, 'updatedAt'>

const ReplyChoices = lazyZodSchema(() =>
  z.object({
    externalId: z.string(),
    labels: z.array(z.string()),
    /** What the bot reads beside the chosen label. */
    note: z.string(),
    chosen: z.number().optional(),
    /** A press may have reached the bot, so no other is taken. */
    unconfirmed: z.boolean().optional(),
    updatedAt: z.number()
  })
)
export type TelegramReplyChoices = Omit<z.infer<typeof ReplyChoices>, 'updatedAt'>
const AllReplyChoices = lazyZodSchema(() => z.record(z.string(), ReplyChoices))

export type TelegramSeenPerson = {
  userId: string
  name: string
  username?: string
  /** Another bot, seen in a group. */
  app?: true
  seenInDm?: boolean
  lastSeenAt: number
}

export type TelegramTrackedThread = {
  conversationId: string
  botId: string
  chatId: number
  kind: 'dm' | 'topic' | 'chain'
  threadId?: number
  rootMessageId?: number
  messageIds: number[]
  updatedAt: number
  lastHandledMessageId?: number
  /** An automation's run opened it: until a chat takes it, only a mention asks the bot there. */
  openedByRun?: true
}

const OwnPost = lazyZodSchema(() => SentPostSchema.extend({ messageId: z.number() }))
export type TelegramOwnPost = z.infer<typeof OwnPost>
/** By private chat: what the bot sent outside its topics since the person's last message there. */
const OwnPosts = lazyZodSchema(() => z.record(z.string(), z.array(OwnPost)))

export type TelegramBotRuntimeState = {
  updateOffset: number
  threads: Record<string, TelegramTrackedThread>
  seenPeople: Record<string, TelegramSeenPerson>
  seenMessages: Record<string, number>
  knownGroupChatIds: number[]
  movedGroups: MovedGroups
  sentAnswers: Record<string, TelegramSentAnswerProgress>
  pendingStatusMessages?: TelegramPendingStatusMessage[]
  ownPosts?: z.infer<typeof OwnPosts>
  /** The buttons under the bot's replies, by reply. */
  replyChoices?: z.infer<typeof AllReplyChoices>
}

export type PersistedTelegramState = {
  version: 1
  bots: Record<string, TelegramBotRuntimeState>
}

const isGroupId = (id: string): boolean => /^-[1-9]\d{0,15}$/.test(id)

export function emptyTelegramBotState(): TelegramBotRuntimeState {
  return {
    updateOffset: 0,
    threads: {},
    seenPeople: {},
    seenMessages: {},
    knownGroupChatIds: [],
    movedGroups: [],
    sentAnswers: {}
  }
}

export type ParsedTelegramStateResult =
  | { ok: true; state: PersistedTelegramState }
  | { ok: false; reason: string }

export function parsePersistedTelegramState(raw: string): ParsedTelegramStateResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, reason: 'corrupt' }
  }
  if (!isPlainRecord(parsed) || !isPlainRecord(parsed.bots)) {
    return { ok: false, reason: 'invalid' }
  }
  if (parsed.version !== 1) {
    return {
      ok: false,
      reason: `v${typeof parsed.version === 'number' ? parsed.version : 'unknown'}`
    }
  }
  const bots: Record<string, TelegramBotRuntimeState> = {}
  for (const [id, entry] of Object.entries(parsed.bots)) {
    if (!isPlainRecord(entry)) {
      continue
    }
    const pendingStatusMessages = parsePendingStatusMessages(entry.pendingStatusMessages)
    bots[id] = {
      updateOffset: typeof entry.updateOffset === 'number' ? entry.updateOffset : 0,
      threads: parseThreads(entry.threads),
      seenPeople: parsePeople(entry.seenPeople),
      seenMessages: parseSeenMessages(entry.seenMessages),
      knownGroupChatIds: Array.isArray(entry.knownGroupChatIds)
        ? entry.knownGroupChatIds.filter((v): v is number => typeof v === 'number')
        : [],
      movedGroups: readMovedGroups(entry.movedGroups, isGroupId),
      sentAnswers: parseSentAnswers(entry.sentAnswers),
      ...(pendingStatusMessages.length > 0 ? { pendingStatusMessages } : {}),
      ownPosts: OwnPosts.safeParse(entry.ownPosts).data,
      replyChoices: AllReplyChoices.safeParse(entry.replyChoices).data
    }
  }
  return { ok: true, state: { version: 1, bots } }
}

export function pruneSeenMessages(map: Record<string, number>, now: number): void {
  const cutoff = now - TELEGRAM_SEEN_MESSAGE_TTL_MS
  const entries = Object.entries(map).filter(([, ts]) => ts >= cutoff)
  const kept =
    entries.length > MAX_SEEN_MESSAGES_PER_BOT
      ? entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_SEEN_MESSAGES_PER_BOT)
      : entries
  for (const key of Object.keys(map)) {
    delete map[key]
  }
  for (const [key, ts] of kept) {
    map[key] = ts
  }
}

export function pruneSentAnswers<T extends { updatedAt: number }>(
  map: Record<string, T>,
  now: number
): void {
  const cutoff = now - TELEGRAM_SEEN_MESSAGE_TTL_MS
  const entries = Object.entries(map).filter(([, entry]) => entry.updatedAt >= cutoff)
  const kept =
    entries.length > MAX_SENT_ANSWERS_PER_BOT
      ? entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, MAX_SENT_ANSWERS_PER_BOT)
      : entries
  for (const key of Object.keys(map)) {
    delete map[key]
  }
  for (const [key, entry] of kept) {
    map[key] = entry
  }
}

export function recordSentAnswerProgress(
  map: Record<string, TelegramSentAnswerProgress>,
  answerKey: string,
  progress: TelegramAnswerProgressWrite,
  now: number
): void {
  pruneSentAnswers(map, now)
  const prev = map[answerKey]
  map[answerKey] = {
    chunksSent: Math.max(prev?.chunksSent ?? 0, progress.chunksSent),
    posted: Boolean(prev?.posted || progress.posted),
    updatedAt: now,
    ...(progress.silentMessageId === undefined ? {} : { silentMessageId: progress.silentMessageId })
  }
}

function parseThreads(raw: unknown): Record<string, TelegramTrackedThread> {
  if (!isPlainRecord(raw)) {
    return {}
  }
  const out: Record<string, TelegramTrackedThread> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (
      isPlainRecord(v) &&
      typeof v.conversationId === 'string' &&
      typeof v.botId === 'string' &&
      typeof v.chatId === 'number' &&
      (v.kind === 'dm' || v.kind === 'topic' || v.kind === 'chain')
    ) {
      out[k] = {
        conversationId: v.conversationId,
        botId: v.botId,
        chatId: v.chatId,
        kind: v.kind,
        ...(typeof v.threadId === 'number' ? { threadId: v.threadId } : {}),
        ...(typeof v.rootMessageId === 'number' ? { rootMessageId: v.rootMessageId } : {}),
        messageIds: Array.isArray(v.messageIds)
          ? v.messageIds.filter((n): n is number => typeof n === 'number')
          : [],
        updatedAt: typeof v.updatedAt === 'number' ? v.updatedAt : 0,
        ...(typeof v.lastHandledMessageId === 'number'
          ? { lastHandledMessageId: v.lastHandledMessageId }
          : {}),
        ...(v.openedByRun === true ? { openedByRun: true as const } : {})
      }
    }
  }
  return out
}

function parsePeople(raw: unknown): Record<string, TelegramSeenPerson> {
  if (!isPlainRecord(raw)) {
    return {}
  }
  const out: Record<string, TelegramSeenPerson> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (isPlainRecord(v) && typeof v.userId === 'string' && typeof v.name === 'string') {
      out[k] = {
        userId: v.userId,
        name: v.name,
        ...(typeof v.username === 'string' ? { username: v.username } : {}),
        ...(v.app === true ? { app: true as const } : {}),
        ...(typeof v.seenInDm === 'boolean' ? { seenInDm: v.seenInDm } : {}),
        lastSeenAt: typeof v.lastSeenAt === 'number' ? v.lastSeenAt : 0
      }
    }
  }
  return out
}

export function mergeSeenPerson(
  prev: TelegramSeenPerson | undefined,
  { seenInDm: incomingDm, ...rest }: Omit<TelegramSeenPerson, 'lastSeenAt'>,
  now: number
): TelegramSeenPerson {
  const seenInDm =
    incomingDm === true || prev?.seenInDm === true
      ? true
      : incomingDm === false && !(prev && prev.seenInDm === undefined)
        ? false
        : prev?.seenInDm
  return { ...rest, ...(seenInDm !== undefined ? { seenInDm } : {}), lastSeenAt: now }
}

function parseSeenMessages(raw: unknown): Record<string, number> {
  if (!isPlainRecord(raw)) {
    return {}
  }
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'number') {
      out[k] = v
    }
  }
  return out
}
export function upsertPendingStatusMessage(
  bot: TelegramBotRuntimeState,
  entry: TelegramPendingStatusMessage
): void {
  const list = (bot.pendingStatusMessages ?? []).filter(
    (e) => !(e.chatId === entry.chatId && e.messageId === entry.messageId)
  )
  list.push({ ...entry, deliveryIds: [...new Set(entry.deliveryIds)] })
  if (list.length > MAX_PENDING_STATUS_MESSAGES_PER_BOT) {
    list.sort((a, b) => b.createdAt - a.createdAt).length = MAX_PENDING_STATUS_MESSAGES_PER_BOT
  }
  bot.pendingStatusMessages = list
}

export function removePendingStatusMessage(
  bot: TelegramBotRuntimeState | undefined,
  chatId: number,
  messageId: number
): boolean {
  const prev = bot?.pendingStatusMessages
  if (!bot || !prev?.length) {
    return false
  }
  const next = prev.filter((e) => !(e.chatId === chatId && e.messageId === messageId))
  if (next.length === prev.length) {
    return false
  }
  bot.pendingStatusMessages = next.length > 0 ? next : undefined
  return true
}

/** False when the move is told again, or too late: then all stays as it is. Conversations stay with
 *  the older id, as the numbers of messages begin again under the new one. */
export function moveBotGroup(
  bot: TelegramBotRuntimeState,
  oldChatId: number,
  newChatId: number
): boolean {
  if (!noteMovedGroup(bot.movedGroups, String(oldChatId), String(newChatId))) {
    return false
  }
  bot.knownGroupChatIds = [
    ...new Set(bot.knownGroupChatIds.map((id) => (id === oldChatId ? newChatId : id)))
  ]
  return true
}

function parsePendingStatusMessages(raw: unknown): TelegramPendingStatusMessage[] {
  if (!Array.isArray(raw)) {
    return []
  }
  return raw.flatMap((v) => {
    if (!isPlainRecord(v) || typeof v.chatId !== 'number' || typeof v.messageId !== 'number') {
      return []
    }
    return [
      {
        externalId: typeof v.externalId === 'string' ? v.externalId : '',
        chatId: v.chatId,
        messageId: v.messageId,
        deliveryIds: Array.isArray(v.deliveryIds)
          ? v.deliveryIds.filter((id): id is string => typeof id === 'string')
          : [],
        createdAt: typeof v.createdAt === 'number' ? v.createdAt : 0
      }
    ]
  })
}
