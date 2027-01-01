// In-memory 6-digit pairing codes for claiming a WeCom Smart Bot's owner (10-minute TTL).
import { randomInt } from 'node:crypto'

export const WECOM_PAIRING_TTL_MS = 10 * 60_000

export class WeComPairingCodes {
  private readonly codes = new Map<string, { code: string; issuedAt: number }>()

  constructor(private readonly now: () => number = Date.now) {}

  ensure(botWid: string): string {
    const live = this.codes.get(botWid)
    if (live && this.now() - live.issuedAt < WECOM_PAIRING_TTL_MS) {
      return live.code
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    this.codes.set(botWid, { code, issuedAt: this.now() })
    return code
  }

  matches(botWid: string, text: string): boolean {
    const trimmed = text.trim()
    if (!/^\d{6}$/.test(trimmed)) {
      return false
    }
    const live = this.codes.get(botWid)
    return Boolean(
      live && this.now() - live.issuedAt < WECOM_PAIRING_TTL_MS && live.code === trimmed
    )
  }

  clear(botWid: string): void {
    this.codes.delete(botWid)
  }

  clearAll(): void {
    this.codes.clear()
  }
}
