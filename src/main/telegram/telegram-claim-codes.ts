// One-time `pair NNNNNN` codes that let the first Telegram user claim a bot connected by token.
import { randomInt } from 'node:crypto'

export const TELEGRAM_CLAIM_CODE_TTL_MS = 3_600_000
export const TELEGRAM_CLAIM_MAX_WRONG = 5
const GUESS_RE = /^pair\s+(\d{1,12})$/i

type ClaimCode = { code: string; issuedAt: number; wrong: number }

export type TelegramClaimCheck = 'match' | 'wrong' | 'not_a_guess'

/** The only record of each unclaimed bot's current code; codes live in memory and never leave the host. */
export class TelegramClaimCodes {
  private readonly codes = new Map<string, ClaimCode>()

  constructor(
    private readonly now: () => number = Date.now,
    private readonly digits: () => string = () => String(randomInt(0, 1_000_000)).padStart(6, '0')
  ) {}

  /** The code to show; a new one once the last expired or ran out of guesses. */
  current(telegramBotId: string): string {
    const live = this.live(telegramBotId)
    if (live) {
      return live.code
    }
    const next = { code: `pair ${this.digits()}`, issuedAt: this.now(), wrong: 0 }
    this.codes.set(telegramBotId, next)
    return next.code
  }

  /** Only `pair <digits>` counts as a guess; a match spends the code. */
  check(telegramBotId: string, text: string): TelegramClaimCheck {
    const guess = GUESS_RE.exec(text.trim())
    if (!guess) {
      return 'not_a_guess'
    }
    const live = this.live(telegramBotId)
    if (live && `pair ${guess[1]}` === live.code) {
      this.codes.delete(telegramBotId)
      return 'match'
    }
    if (live && ++live.wrong >= TELEGRAM_CLAIM_MAX_WRONG) {
      this.codes.delete(telegramBotId)
    }
    return 'wrong'
  }

  clear(telegramBotId: string): void {
    this.codes.delete(telegramBotId)
  }

  private live(telegramBotId: string): ClaimCode | null {
    const entry = this.codes.get(telegramBotId)
    if (
      !entry ||
      entry.wrong >= TELEGRAM_CLAIM_MAX_WRONG ||
      this.now() - entry.issuedAt >= TELEGRAM_CLAIM_CODE_TTL_MS
    ) {
      return null
    }
    return entry
  }
}
