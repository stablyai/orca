// Persisted per-answer delivery progress, including pending reply-chain anchors.
export const TELEGRAM_SEEN_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const MAX_SENT_ANSWERS_PER_BOT = 500

export type TelegramSentAnswerProgress = {
  chunksSent: number
  posted: boolean
  acceptedMessageId?: number
  pendingThreadMessageIds?: number[]
  updatedAt: number
}

export type TelegramSentAnswerProgressUpdate = {
  chunksSent: number
  posted: boolean
  acceptedMessageId?: number | null
  pendingThreadMessageIds?: readonly number[]
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validMessageId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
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

export function recordSentAnswerProgress(
  map: Record<string, TelegramSentAnswerProgress>,
  answerKey: string,
  progress: TelegramSentAnswerProgressUpdate,
  now: number
): void {
  pruneSentAnswers(map, now)
  const prev = map[answerKey]
  const acceptedMessageId =
    progress.acceptedMessageId === null
      ? undefined
      : (progress.acceptedMessageId ?? prev?.acceptedMessageId)
  const pendingThreadMessageIds =
    progress.pendingThreadMessageIds !== undefined
      ? [...new Set(progress.pendingThreadMessageIds.filter(validMessageId))]
      : prev?.pendingThreadMessageIds
  map[answerKey] = {
    chunksSent: Math.max(prev?.chunksSent ?? 0, progress.chunksSent),
    posted: Boolean(prev?.posted || progress.posted),
    ...(acceptedMessageId !== undefined ? { acceptedMessageId } : {}),
    ...(pendingThreadMessageIds && pendingThreadMessageIds.length > 0
      ? { pendingThreadMessageIds }
      : {}),
    updatedAt: now
  }
}

export function parseSentAnswers(raw: unknown): Record<string, TelegramSentAnswerProgress> {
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
      const acceptedMessageId = validMessageId(v.acceptedMessageId)
        ? v.acceptedMessageId
        : undefined
      const pendingThreadMessageIds = Array.isArray(v.pendingThreadMessageIds)
        ? v.pendingThreadMessageIds.filter(validMessageId)
        : []
      out[k] = {
        chunksSent: v.chunksSent,
        posted: v.posted,
        ...(acceptedMessageId !== undefined ? { acceptedMessageId } : {}),
        ...(pendingThreadMessageIds.length > 0 ? { pendingThreadMessageIds } : {}),
        updatedAt: v.updatedAt
      }
    }
  }
  return out
}
