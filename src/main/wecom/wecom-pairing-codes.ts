// In-memory owner pairing codes for WeCom, with a short TTL and brute-force attempt caps.
// A stranger can only become the owner by sending the code this host shows in Orca, so the first
// message a bot ever receives in a direct chat can never make its sender the owner.
import { randomInt } from 'node:crypto'

export const DEFAULT_PAIRING_CODE_TTL_MS = 60 * 60 * 1_000
export const MAX_PAIRING_ATTEMPTS_PER_SENDER = 5
export const MAX_PAIRING_ATTEMPTS_PER_CODE = 10
export const MAX_PAIRING_CODES_PER_HOUR = 3
const MINT_WINDOW_MS = 60 * 60 * 1_000
/** Only a message shaped like the shown command is a guess; ordinary chat never counts. */
const PAIRING_COMMAND = /^pair\s+(\d+)$/i

type BotPairing = {
  code?: { value: string; expiresAt: number; attempts: number; pending?: boolean }
  mintedAt: number[]
  senderAttempts: Map<string, number>
}

export class WeComPairingCodeBook {
  private readonly bots = new Map<string, BotPairing>()
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  private botOf(wecomBotId: string): BotPairing {
    let bot = this.bots.get(wecomBotId)
    if (!bot) {
      bot = { mintedAt: [], senderAttempts: new Map() }
      this.bots.set(wecomBotId, bot)
    }
    return bot
  }

  getActive(wecomBotId: string): string | undefined {
    const bot = this.bots.get(wecomBotId)
    if (bot?.code && this.now() >= bot.code.expiresAt) {
      bot.code = undefined
    }
    return bot?.code?.value
  }

  /** The live code, or a new one while the hour's allowance lasts; undefined until it frees up. */
  ensure(wecomBotId: string): string | undefined {
    const active = this.getActive(wecomBotId)
    if (active) {
      return active
    }
    const bot = this.botOf(wecomBotId)
    const now = this.now()
    bot.mintedAt = bot.mintedAt.filter((at) => now - at < MINT_WINDOW_MS)
    if (bot.mintedAt.length >= MAX_PAIRING_CODES_PER_HOUR) {
      return undefined
    }
    if (bot.mintedAt.length === 0) {
      bot.senderAttempts.clear()
    }
    bot.mintedAt.push(now)
    bot.code = {
      value: String(randomInt(100_000, 1_000_000)),
      expiresAt: now + DEFAULT_PAIRING_CODE_TTL_MS,
      attempts: 0
    }
    return bot.code.value
  }

  remainingMs(wecomBotId: string): number | undefined {
    const code = this.bots.get(wecomBotId)?.code
    return code ? Math.max(0, code.expiresAt - this.now()) : undefined
  }

  clear(wecomBotId: string): void {
    this.bots.delete(wecomBotId)
  }

  /** True only for the exact live code from a sender under both attempt caps; burns it on success. */
  match(
    wecomBotId: string,
    senderUserId: string,
    text: string,
    alreadyHasOwner: boolean
  ): ((success: boolean) => void) | null {
    const bot = this.bots.get(wecomBotId)
    const code = this.getActive(wecomBotId)
    if (!bot?.code || bot.code.pending || !code) {
      return null
    }
    const match = PAIRING_COMMAND.exec(text.trim())
    if (!match) {
      return null
    }
    const senderAttempts = bot.senderAttempts.get(senderUserId) ?? 0
    if (senderAttempts >= MAX_PAIRING_ATTEMPTS_PER_SENDER) {
      return null
    }
    bot.code.attempts += 1
    if (bot.code.attempts > MAX_PAIRING_ATTEMPTS_PER_CODE) {
      bot.code = undefined
      return null
    }
    if (match[1] !== code || alreadyHasOwner) {
      bot.senderAttempts.set(senderUserId, senderAttempts + 1)
      return null
    }
    const reserved = bot.code
    reserved.pending = true
    return (success) => {
      if (bot.code !== reserved) {
        return
      }
      if (success) {
        bot.code = undefined
        bot.senderAttempts.delete(senderUserId)
      } else {
        reserved.pending = false
        reserved.attempts--
      }
    }
  }
}
