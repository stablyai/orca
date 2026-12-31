// One-time `pair NNNNNN` codes that let the first person claim an account that was connected without an owner.
import { randomInt } from 'node:crypto'

export const CLAIM_CODE_TTL_MS = 3_600_000
export const CLAIM_GUESS_WINDOW_MS = 3_600_000
export const CLAIM_MAX_WRONG = 5
const GUESS_RE = /^pair\s+(\d{1,12})$/i

/** Answers the pair code, in the chat app. */
export const claimedGreeting = (name: string, botName: string): string =>
  `Hi ${name}! Send me a message anytime to ask ${botName}.`

export type ClaimCheck = 'match' | 'wrong' | 'locked' | 'not_a_guess'

/** The only record of each unclaimed account's code and wrong guesses; memory only, never leaves the host. */
export class ClaimCodes {
  private readonly codes = new Map<string, { code: string; issuedAt: number }>()
  // Per account, not per code: a new code never resets the hour's wrong guesses.
  private readonly guesses = new Map<string, { since: number; wrong: number }>()

  constructor(
    private readonly now: () => number = Date.now,
    private readonly digits: () => string = () => String(randomInt(0, 1_000_000)).padStart(6, '0')
  ) {}

  /** The account's one code until it is used or an hour old; asking again returns the same code. */
  current(account: string): string {
    const live = this.codes.get(account)
    if (live && this.now() - live.issuedAt < CLAIM_CODE_TTL_MS) {
      return live.code
    }
    const code = `pair ${this.digits()}`
    this.codes.set(account, { code, issuedAt: this.now() })
    return code
  }

  /** Only `pair <digits>` counts; after 5 wrong in an hour every guess is ignored until it passes. */
  check(account: string, text: string): ClaimCheck {
    const guess = GUESS_RE.exec(text.trim())
    if (!guess) {
      return 'not_a_guess'
    }
    const now = this.now()
    let window = this.guesses.get(account)
    if (!window || now - window.since >= CLAIM_GUESS_WINDOW_MS) {
      window = { since: now, wrong: 0 }
      this.guesses.set(account, window)
    }
    if (window.wrong >= CLAIM_MAX_WRONG) {
      return 'locked'
    }
    const live = this.codes.get(account)
    if (live && now - live.issuedAt < CLAIM_CODE_TTL_MS && `pair ${guess[1]}` === live.code) {
      this.clear(account)
      return 'match'
    }
    window.wrong += 1
    return 'wrong'
  }

  /** The account's next code is a new one; its wrong guesses still count. */
  expire(account: string): void {
    this.codes.delete(account)
  }

  clear(account: string): void {
    this.codes.delete(account)
    this.guesses.delete(account)
  }
}
