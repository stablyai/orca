// Serialization/validation helpers for ~/.orca/telegram/state.json.
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, open, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
export const TELEGRAM_SEEN_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_SEEN_MESSAGES_PER_BOT = 5_000
export const MAX_SENT_ANSWERS_PER_BOT = 500

export type TelegramSentAnswerProgress = {
  chunksSent: number
  posted: boolean
  updatedAt: number
}

export type TelegramSeenPerson = {
  userId: string
  name: string
  username?: string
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
}

export type TelegramBotRuntimeState = {
  updateOffset: number
  threads: Record<string, TelegramTrackedThread>
  seenPeople: Record<string, TelegramSeenPerson>
  seenMessages: Record<string, number>
  knownGroupChatIds: number[]
  sentAnswers: Record<string, TelegramSentAnswerProgress>
}

export type PersistedTelegramState = {
  version: 1
  bots: Record<string, TelegramBotRuntimeState>
}

export function emptyTelegramBotState(): TelegramBotRuntimeState {
  return {
    updateOffset: 0,
    threads: {},
    seenPeople: {},
    seenMessages: {},
    knownGroupChatIds: [],
    sentAnswers: {}
  }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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
  if (!isObjectRecord(parsed) || !isObjectRecord(parsed.bots)) {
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
    if (!isObjectRecord(entry)) {
      continue
    }
    bots[id] = {
      updateOffset: typeof entry.updateOffset === 'number' ? entry.updateOffset : 0,
      threads: parseThreads(entry.threads),
      seenPeople: parsePeople(entry.seenPeople),
      seenMessages: parseSeenMessages(entry.seenMessages),
      knownGroupChatIds: Array.isArray(entry.knownGroupChatIds)
        ? entry.knownGroupChatIds.filter((v): v is number => typeof v === 'number')
        : [],
      sentAnswers: parseSentAnswers(entry.sentAnswers)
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

export function pruneSentAnswers(
  map: Record<string, TelegramSentAnswerProgress>,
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

export async function writeAtomicStateFile(filePath: string, snapshot: string): Promise<void> {
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  try {
    await chmod(dir, 0o700)
  } catch {}
  const temp = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    const handle = await open(temp, 'wx', 0o600)
    try {
      await handle.writeFile(snapshot, 'utf8')
      await handle.chmod(0o600)
    } finally {
      await handle.close()
    }
    await rename(temp, filePath)
  } finally {
    await rm(temp, { force: true }).catch(() => undefined)
  }
}

export function recordSentAnswerProgress(
  map: Record<string, TelegramSentAnswerProgress>,
  answerKey: string,
  progress: { chunksSent: number; posted: boolean },
  now: number
): void {
  pruneSentAnswers(map, now)
  const prev = map[answerKey]
  map[answerKey] = {
    chunksSent: Math.max(prev?.chunksSent ?? 0, progress.chunksSent),
    posted: Boolean(prev?.posted || progress.posted),
    updatedAt: now
  }
}

function parseThreads(raw: unknown): Record<string, TelegramTrackedThread> {
  if (!isObjectRecord(raw)) {
    return {}
  }
  const out: Record<string, TelegramTrackedThread> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (
      isObjectRecord(v) &&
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
        updatedAt: typeof v.updatedAt === 'number' ? v.updatedAt : 0
      }
    }
  }
  return out
}

function parsePeople(raw: unknown): Record<string, TelegramSeenPerson> {
  if (!isObjectRecord(raw)) {
    return {}
  }
  const out: Record<string, TelegramSeenPerson> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (isObjectRecord(v) && typeof v.userId === 'string' && typeof v.name === 'string') {
      out[k] = {
        userId: v.userId,
        name: v.name,
        ...(typeof v.username === 'string' ? { username: v.username } : {}),
        lastSeenAt: typeof v.lastSeenAt === 'number' ? v.lastSeenAt : 0
      }
    }
  }
  return out
}

function parseSeenMessages(raw: unknown): Record<string, number> {
  if (!isObjectRecord(raw)) {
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

function parseSentAnswers(raw: unknown): Record<string, TelegramSentAnswerProgress> {
  if (!isObjectRecord(raw)) {
    return {}
  }
  const out: Record<string, TelegramSentAnswerProgress> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (
      isObjectRecord(v) &&
      typeof v.chunksSent === 'number' &&
      typeof v.posted === 'boolean' &&
      typeof v.updatedAt === 'number'
    ) {
      out[k] = { chunksSent: v.chunksSent, posted: v.posted, updatedAt: v.updatedAt }
    }
  }
  return out
}
