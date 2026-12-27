import { isPlainRecord } from '#shared/validation/plain-record'
import type { TelegramBotRuntimeState, TelegramSentAnswerProgress } from './telegram-state-codec'

const REMEMBERED_ANSWERS = 500

export type TelegramFinishedSlot = { startedAt: number; meta: { replyToMessageId: number } }

/** One answer's progress, kept across drains so a retry neither resends what Telegram took nor
 *  closes another message's status. */
export type AnswerProgress = {
  rows: Set<string>
  slot?: TelegramFinishedSlot
  chunksSent: number
  posted: boolean
}

/** Progress per answer; oldest forgotten first. */
export class TelegramAnswerProgress {
  private readonly answers = new Map<string, AnswerProgress>()

  get(key: string): AnswerProgress {
    let entry = this.answers.get(key)
    if (!entry) {
      entry = { rows: new Set(), chunksSent: 0, posted: false }
      this.answers.set(key, entry)
      if (this.answers.size > REMEMBERED_ANSWERS) {
        this.answers.delete(this.answers.keys().next().value!)
      }
    }
    return entry
  }

  clearBot(telegramBotId?: string): void {
    const prefix = telegramBotId ? `telegram:${telegramBotId}:` : ''
    for (const key of this.answers.keys()) {
      if (key.startsWith(prefix)) {
        this.answers.delete(key)
      }
    }
  }
}

/** Silent posts nothing has rung below yet, by the request each was for. */
export function silentPostsIn(
  bot: TelegramBotRuntimeState | undefined,
  conversationId: string
): Map<string, number> {
  const prefix = `${conversationId}\0`
  return new Map(
    Object.entries(bot?.sentAnswers ?? {}).flatMap(([key, { silentMessageId }]) =>
      key.startsWith(prefix) && silentMessageId !== undefined
        ? [[key.slice(prefix.length), silentMessageId] as const]
        : []
    )
  )
}

export function forgetSilentPosts(
  bot: TelegramBotRuntimeState | undefined,
  conversationId: string,
  before: number
): void {
  for (const [key, answer] of Object.entries(bot?.sentAnswers ?? {})) {
    if (key.startsWith(`${conversationId}\0`) && (answer.silentMessageId ?? before) < before) {
      delete answer.silentMessageId
    }
  }
}

export function parseSentAnswers(raw: unknown): Record<string, TelegramSentAnswerProgress> {
  if (!isPlainRecord(raw)) {
    return {}
  }
  const out: Record<string, TelegramSentAnswerProgress> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (
      isPlainRecord(v) &&
      typeof v.chunksSent === 'number' &&
      typeof v.posted === 'boolean' &&
      typeof v.updatedAt === 'number'
    ) {
      out[k] = {
        chunksSent: v.chunksSent,
        posted: v.posted,
        updatedAt: v.updatedAt,
        ...(typeof v.silentMessageId === 'number' ? { silentMessageId: v.silentMessageId } : {})
      }
    }
  }
  return out
}
