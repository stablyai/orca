// How long each phone opened by sign-in may stay connected: until its newest pass runs out. One paired
// by QR code has no accountPhone, and nothing here applies to it.
import {
  RENEW_PHONE_PASS_METHOD,
  type RenewPhonePassResult
} from '../../../../../shared/phone-pass-contract'
import type { PhoneAccountAccess } from '../../../../phone-account-access/phone-account-access'
import type { AuthenticatedMobileSocket } from '../../mobile/mobile-socket-wiring'
import type { AccountPhone } from './device-entry'

// A phone whose pass doesn't count has one to two of these to show a newer one.
const CHECK_MS = 30_000

export class AccountPhoneSessions {
  // Until when, by sign-in; in memory, so after a restart each phone shows its pass again.
  private readonly passes = new Map<string, number>()
  private readonly warned = new WeakSet<AuthenticatedMobileSocket>()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly deps: {
      phoneOf: (deviceId: string) => AccountPhone | undefined
      closeSockets: (ended: (socket: AuthenticatedMobileSocket) => boolean) => void
      access: () => Pick<PhoneAccountAccess, 'renew'> | null
    }
  ) {}

  async renew(phone: AccountPhone | undefined, token: string): Promise<RenewPhonePassResult> {
    const pass = phone ? ((await this.deps.access()?.renew(phone, token)) ?? 'try_again') : 'failed'
    if (typeof pass === 'string') {
      return { v: 1, state: 'refused', reason: pass }
    }
    this.extend(pass)
    return { v: 1, state: 'ok' }
  }

  extend({ sessionId, until }: { sessionId: string; until: number }): void {
    this.passes.set(sessionId, Math.max(until, this.passes.get(sessionId) ?? 0))
  }

  refuses(phone: AccountPhone | undefined, method: string): boolean {
    return phone !== undefined && method !== RENEW_PHONE_PASS_METHOD && !this.holds(phone)
  }

  connected(socket: AuthenticatedMobileSocket): void {
    if (!this.timer && this.deps.phoneOf(socket.device.deviceId)) {
      this.timer = setInterval(() => this.check(), CHECK_MS)
      this.timer.unref?.()
    }
  }

  /** Cuts off the phones of these sign-ins now, or every phone opened by sign-in. */
  end(sessionIds?: readonly string[]): void {
    for (const sessionId of sessionIds ?? [...this.passes.keys()]) {
      this.passes.delete(sessionId)
    }
    this.deps.closeSockets((socket) => {
      const phone = this.deps.phoneOf(socket.device.deviceId)
      return phone !== undefined && sessionIds?.includes(phone.sessionId) !== false
    })
  }

  private holds(phone: AccountPhone): boolean {
    return (this.passes.get(phone.sessionId) ?? 0) > Date.now()
  }

  private check(): void {
    let open = false
    this.deps.closeSockets((socket) => {
      const phone = this.deps.phoneOf(socket.device.deviceId)
      open ||= phone !== undefined
      if (!phone || this.holds(phone)) {
        this.warned.delete(socket)
        return false
      }
      const over = this.warned.has(socket)
      this.warned.add(socket)
      return over
    })
    if (!open) {
      clearInterval(this.timer ?? undefined)
      this.timer = null
    }
  }
}
