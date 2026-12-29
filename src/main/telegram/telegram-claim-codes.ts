// One-time `pair NNNNNN` codes that let the first Telegram user claim a bot connected by token.
import { randomInt } from 'node:crypto'

export const TELEGRAM_CLAIM_CODE_TTL_MS = 3_600_000
export const TELEGRAM_CLAIM_GUESS_WINDOW_MS = 3_600_000
export const TELEGRAM_CLAIM_MAX_WRONG = 5
const GUESS_RE = /^pair\s+(\d{1,12})$/i

export type TelegramClaimCheck = 'match' | 'wrong' | 'locked' | 'not_a_guess'

/** The only record of each unclaimed bot's code and wrong guesses; memory only, never leaves the host. */
export class TelegramClaimCodes {
  private readonly codes = new Map<string, { code: string; issuedAt: number }>()
  // Per bot, not per code: a new code never resets the hour's wrong guesses.
  private readonly guesses = new Map<string, { since: number; wrong: number }>()

  constructor(
    private readonly now: () => number = Date.now,
    private readonly digits: () => string = () => String(randomInt(0, 1_000_000)).padStart(6, '0')
  ) {}

  /** The bot's one code until it is used or an hour old; asking again returns the same code. */
  current(telegramBotId: string): string {
    const live = this.codes.get(telegramBotId)
    if (live && this.now() - live.issuedAt < TELEGRAM_CLAIM_CODE_TTL_MS) {
      return live.code
    }
    const code = `pair ${this.digits()}`
    this.codes.set(telegramBotId, { code, issuedAt: this.now() })
    return code
  }

  /** Only `pair <digits>` counts; after 5 wrong in an hour every guess is ignored until it passes. */
  check(telegramBotId: string, text: string): TelegramClaimCheck {
    const guess = GUESS_RE.exec(text.trim())
    if (!guess) {
      return 'not_a_guess'
    }
    const now = this.now()
    let window = this.guesses.get(telegramBotId)
    if (!window || now - window.since >= TELEGRAM_CLAIM_GUESS_WINDOW_MS) {
      window = { since: now, wrong: 0 }
      this.guesses.set(telegramBotId, window)
    }
    if (window.wrong >= TELEGRAM_CLAIM_MAX_WRONG) {
      return 'locked'
    }
    const live = this.codes.get(telegramBotId)
    if (
      live &&
      now - live.issuedAt < TELEGRAM_CLAIM_CODE_TTL_MS &&
      `pair ${guess[1]}` === live.code
    ) {
      this.clear(telegramBotId)
      return 'match'
    }
    window.wrong += 1
    return 'wrong'
  }

  clear(telegramBotId: string): void {
    this.codes.delete(telegramBotId)
    this.guesses.delete(telegramBotId)
  }
}
