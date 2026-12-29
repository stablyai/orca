// Owner pairing codes for WeCom: only someone who sends the code Orca shows becomes the owner, so a
// stranger's first message never does. Short-lived, with brute-force caps.
import { randomInt } from 'node:crypto'

export const PAIRING_CODE_TTL_MS = 60 * 60 * 1_000
const MINT_WINDOW_MS = 60 * 60 * 1_000
const MAX_MINTS_PER_HOUR = 3
const MAX_GUESSES_PER_SENDER = 5
const MAX_GUESSES_PER_CODE = 10
/** Only a message shaped like the shown command counts as a guess. */
const PAIRING_COMMAND = /^pair\s+(\d{6})$/i

type Pairing = {
  code: { value: string; expiresAt: number; guesses: number } | null
  mintedAt: number[]
  guessesBySender: Map<string, number>
}

export class WeComPairingCodes {
  private readonly bots = new Map<string, Pairing>()

  constructor(private readonly now: () => number = Date.now) {}

  /** The live code, or a new one while the hour's allowance lasts. */
  ensure(wecomBotId: string): string | undefined {
    const bot = this.pairingOf(wecomBotId)
    const now = this.now()
    if (bot.code && now >= bot.code.expiresAt) {
      bot.code = null
    }
    if (bot.code) {
      return bot.code.value
    }
    bot.mintedAt = bot.mintedAt.filter((at) => now - at < MINT_WINDOW_MS)
    if (bot.mintedAt.length >= MAX_MINTS_PER_HOUR) {
      return undefined
    }
    if (bot.mintedAt.length === 0) {
      bot.guessesBySender.clear()
    }
    bot.mintedAt.push(now)
    bot.code = {
      value: String(randomInt(100_000, 1_000_000)),
      expiresAt: now + PAIRING_CODE_TTL_MS,
      guesses: 0
    }
    return bot.code.value
  }

  active(wecomBotId: string): string | undefined {
    const bot = this.bots.get(wecomBotId)
    if (bot?.code && this.now() >= bot.code.expiresAt) {
      bot.code = null
    }
    return bot?.code?.value ?? undefined
  }

  clear(wecomBotId: string): void {
    this.bots.delete(wecomBotId)
  }

  /** True when `text` is the live code from a sender still under both caps; burns the code. */
  consume(wecomBotId: string, senderUserId: string, text: string): boolean {
    const bot = this.bots.get(wecomBotId)
    const code = this.active(wecomBotId)
    const match = PAIRING_COMMAND.exec(text.trim())
    if (!bot?.code || !code || !match) {
      return false
    }
    bot.code.guesses += 1
    if (bot.code.guesses > MAX_GUESSES_PER_CODE) {
      bot.code = null
      return false
    }
    if (
      match[1] !== code ||
      (bot.guessesBySender.get(senderUserId) ?? 0) >= MAX_GUESSES_PER_SENDER
    ) {
      bot.guessesBySender.set(senderUserId, (bot.guessesBySender.get(senderUserId) ?? 0) + 1)
      return false
    }
    bot.code = null
    return true
  }

  private pairingOf(wecomBotId: string): Pairing {
    let bot = this.bots.get(wecomBotId)
    if (!bot) {
      bot = { code: null, mintedAt: [], guessesBySender: new Map() }
      this.bots.set(wecomBotId, bot)
    }
    return bot
  }
}
