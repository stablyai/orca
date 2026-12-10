// In-memory manual-setup owner pairing codes with short TTL and brute-force attempt caps.
import { randomInt } from 'node:crypto'

export const DEFAULT_PAIRING_CODE_TTL_MS = 60 * 60 * 1_000
export const MAX_PAIRING_ATTEMPTS_PER_SENDER = 5
export const MAX_PAIRING_ATTEMPTS_PER_CODE = 10

type PendingPairing = {
  code: string
  expiresAt: number
  totalAttempts: number
  senderAttempts: Map<string, number>
}

export class LarkPairingCodeBook {
  private readonly entries = new Map<string, PendingPairing>()
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  set(appId: string, code: string, ttlMs = DEFAULT_PAIRING_CODE_TTL_MS): void {
    this.entries.set(appId, {
      code: code.trim(),
      expiresAt: this.now() + ttlMs,
      totalAttempts: 0,
      senderAttempts: new Map()
    })
  }

  getActive(appId: string): string | undefined {
    const pending = this.entries.get(appId)
    if (!pending) {
      return undefined
    }
    if (this.now() > pending.expiresAt) {
      this.entries.delete(appId)
      return undefined
    }
    return pending.code
  }

  ensure(appId: string): string {
    const active = this.getActive(appId)
    if (active) {
      return active
    }
    const code = String(randomInt(100_000, 1_000_000))
    this.set(appId, code)
    return code
  }

  clear(appId: string): void {
    this.entries.delete(appId)
  }

  consumeMatch(appId: string, senderOpenId: string, text: string, hasOwner: boolean): boolean {
    const pending = this.entries.get(appId)
    if (!pending) {
      return false
    }
    if (hasOwner || this.now() > pending.expiresAt) {
      this.entries.delete(appId)
      return false
    }
    const senderTries = pending.senderAttempts.get(senderOpenId) ?? 0
    if (senderTries >= MAX_PAIRING_ATTEMPTS_PER_SENDER) {
      return false
    }
    const match = /^(?:pair\s+)?(\d{6})$/i.exec(text.trim())
    if (match && match[1] === pending.code) {
      this.entries.delete(appId)
      return true
    }
    pending.totalAttempts += 1
    pending.senderAttempts.set(senderOpenId, senderTries + 1)
    if (pending.totalAttempts >= MAX_PAIRING_ATTEMPTS_PER_CODE) {
      this.entries.delete(appId)
    }
    return false
  }
}
