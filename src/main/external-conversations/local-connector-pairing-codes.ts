// In-memory owner pairing codes for local connectors (Feishu/Lark, DingTalk): short TTL and brute-force caps.
import { randomInt } from 'node:crypto'

export const DEFAULT_PAIRING_CODE_TTL_MS = 60 * 60 * 1_000
export const MAX_PAIRING_ATTEMPTS_PER_SENDER = 5
export const MAX_PAIRING_ATTEMPTS_PER_CODE = 10
export const MAX_PAIRING_CODES_PER_HOUR = 3
const MINT_WINDOW_MS = 60 * 60 * 1_000
// Only a message shaped like the shown command is a guess; an ordinary DM never counts.
const PAIR_COMMAND = /^pair\s+(\d+)$/i

/** The code in a `pair <code>` message, or undefined for any other text. */
export function parsePairCommand(text: string): string | undefined {
  return PAIR_COMMAND.exec(text.trim())?.[1]
}

type AppPairing = {
  code?: { value: string; expiresAt: number; attempts: number }
  /** When each code of the last hour was minted: a burned code is not replaced for free. */
  mintedAt: number[]
  /** Wrong guesses per sender, kept across codes until the mint window is empty again. */
  senderAttempts: Map<string, number>
}

export class LocalPairingCodeBook {
  private readonly apps = new Map<string, AppPairing>()
  private readonly now: () => number
  private readonly parseGuess: (text: string) => string | undefined

  constructor(
    now: () => number = Date.now,
    parseGuess: (text: string) => string | undefined = parsePairCommand
  ) {
    this.now = now
    this.parseGuess = parseGuess
  }

  private appOf(appId: string): AppPairing {
    let app = this.apps.get(appId)
    if (!app) {
      app = { mintedAt: [], senderAttempts: new Map() }
      this.apps.set(appId, app)
    }
    return app
  }

  set(appId: string, code: string): void {
    const app = this.appOf(appId)
    app.code = {
      value: code.trim(),
      expiresAt: this.now() + DEFAULT_PAIRING_CODE_TTL_MS,
      attempts: 0
    }
  }

  getActive(appId: string): string | undefined {
    const app = this.apps.get(appId)
    if (app?.code && this.now() > app.code.expiresAt) {
      app.code = undefined
    }
    return app?.code?.value
  }

  /** The live code, or a new one while the hour's allowance lasts; undefined until it frees up. */
  ensure(appId: string): string | undefined {
    const active = this.getActive(appId)
    if (active) {
      return active
    }
    const app = this.appOf(appId)
    const now = this.now()
    app.mintedAt = app.mintedAt.filter((at) => now - at < MINT_WINDOW_MS)
    if (app.mintedAt.length >= MAX_PAIRING_CODES_PER_HOUR) {
      return undefined
    }
    if (app.mintedAt.length === 0) {
      app.senderAttempts.clear()
    }
    app.mintedAt.push(now)
    this.set(appId, String(randomInt(100_000, 1_000_000)))
    return app.code?.value
  }

  clear(appId: string): void {
    this.apps.delete(appId)
  }

  consumeMatch(appId: string, senderOpenId: string, text: string, hasOwner: boolean): boolean {
    const app = this.apps.get(appId)
    if (!app?.code) {
      return false
    }
    if (hasOwner || this.now() > app.code.expiresAt) {
      app.code = undefined
      return false
    }
    const guess = this.parseGuess(text)
    const senderTries = app.senderAttempts.get(senderOpenId) ?? 0
    if (guess === undefined || senderTries >= MAX_PAIRING_ATTEMPTS_PER_SENDER) {
      return false
    }
    if (guess === app.code.value) {
      this.apps.delete(appId)
      return true
    }
    app.code.attempts += 1
    app.senderAttempts.set(senderOpenId, senderTries + 1)
    if (app.code.attempts >= MAX_PAIRING_ATTEMPTS_PER_CODE) {
      app.code = undefined
    }
    return false
  }
}
