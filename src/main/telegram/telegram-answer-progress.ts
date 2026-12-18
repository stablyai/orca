// Per-answer progress shared by drains; old answers are forgotten first.
export type TelegramFinishedSlot = { startedAt: number; meta: { replyToMessageId: number } }

export type AnswerProgress = {
  rows: Set<string>
  slot?: TelegramFinishedSlot
  chunksSent: number
  posted: boolean
  acceptedMessageId?: number
  pendingThreadMessageIds: number[]
}

export class TelegramAnswerProgress {
  private readonly answers = new Map<string, AnswerProgress>()
  private readonly maxRemembered: number

  constructor(maxRemembered = 500) {
    this.maxRemembered = maxRemembered
  }

  get(key: string): AnswerProgress {
    let entry = this.answers.get(key)
    if (!entry) {
      entry = {
        rows: new Set(),
        chunksSent: 0,
        posted: false,
        pendingThreadMessageIds: []
      }
      this.answers.set(key, entry)
      if (this.answers.size > this.maxRemembered) {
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
