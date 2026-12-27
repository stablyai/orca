// How long each phone opened by sign-in may stay connected: until its newest pass runs out. One paired
// by QR code has no accountPhone, and nothing here applies to it. One instance keeps the owner's own
// phones and another the teammates' phones, each only its own devices and passes.
import {
  RENEW_PHONE_PASS_METHOD,
  type RenewPhonePassResult
} from '../../../../../shared/phone-pass-contract'
import type { PhoneAccountAccess } from '../../../../phone-account-access/phone-account-access'
import type { AuthenticatedMobileSocket } from '../../mobile/mobile-socket-wiring'
import type { RemovedPhoneSignOut } from '../../../../phone-account-access/signed-in-phones'
import type { PhonePass } from '../../../../phone-account-access/phone-pass-verifier'
import type { AccountPhone, DeviceEntry } from './device-entry'

// A phone whose pass doesn't count has one to two of these to show a newer one.
const CHECK_MS = 30_000

type SignedInDevice = Pick<DeviceEntry, 'deviceId' | 'accountPhone' | 'forkedFrom'>

export class AccountPhoneSessions<Device extends SignedInDevice = DeviceEntry> {
  // Until when, by sign-in; in memory, so after a restart each phone shows its pass again.
  private readonly passes = new Map<string, number>()
  private readonly warned = new WeakSet<AuthenticatedMobileSocket>()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly deps: {
      phoneOf: (deviceId: string) => AccountPhone | undefined
      closeSockets: (ended: (socket: AuthenticatedMobileSocket) => boolean) => void
      access: () => Pick<PhoneAccountAccess, 'phones'> | null
      /** What a newer pass proves for this phone, or why it doesn't count. */
      check: (phone: AccountPhone, token: string) => Promise<PhonePass | string> | undefined
      devices: () => readonly Device[]
      revoke: (device: Device) => boolean
    }
  ) {}

  async renew(phone: AccountPhone | undefined, token: string): Promise<RenewPhonePassResult> {
    const pass = phone ? ((await this.deps.check(phone, token)) ?? 'try_again') : 'failed'
    if (typeof pass === 'string') {
      return { v: 1, state: 'refused', reason: pass }
    }
    this.extend(pass)
    void this.deps.access()?.phones.letIn(pass)
    return { v: 1, state: 'ok' }
  }

  extend({ sessionId, until }: { sessionId: string; until: number }): void {
    this.passes.set(sessionId, Math.max(until, this.passes.get(sessionId) ?? 0))
  }

  refuses(phone: AccountPhone | undefined, method: string): boolean {
    return phone !== undefined && method !== RENEW_PHONE_PASS_METHOD && !this.holds(phone)
  }

  connected(socket: AuthenticatedMobileSocket): void {
    const phone = this.deps.phoneOf(socket.device.deviceId)
    if (phone && this.holds(phone)) {
      void this.deps.access()?.phones.letIn(phone)
    }
    if (!this.timer && phone) {
      this.timer = setInterval(() => this.check(), CHECK_MS)
      this.timer.unref?.()
    }
  }

  /** Cuts off phones opened by sign-in: all until each shows its pass again, or removed sign-ins' for
   *  good. Cut off first, so a cleanup that fails keeps the row, not the access. */
  end(sessionIds?: readonly string[]): void {
    for (const sessionId of sessionIds ?? [...this.passes.keys()]) {
      this.passes.delete(sessionId)
    }
    this.deps.closeSockets((socket) => {
      const phone = this.deps.phoneOf(socket.device.deviceId)
      return phone !== undefined && sessionIds?.includes(phone.sessionId) !== false
    })
    for (const device of sessionIds ? this.deps.devices() : []) {
      const { accountPhone, forkedFrom } = device
      if (!forkedFrom && accountPhone && sessionIds?.includes(accountPhone.sessionId)) {
        this.deps.revoke(device)
      }
    }
  }

  /** Removes phones opened with any account but this one: signed out, or another account's. */
  forget(keptAccount: string | null): void {
    const forgotten = this.deps
      .devices()
      .flatMap(({ accountPhone }) =>
        accountPhone && accountPhone.accountId !== keptAccount ? [accountPhone.sessionId] : []
      )
    if (forgotten.length > 0) {
      this.end(forgotten)
    }
  }

  /** Remove, as a person asks for it: a phone opened by sign-in is signed out of Orca too, which
   *  `signOut` tells once tried. */
  remove(device: Device): { revoked: boolean; signOut?: Promise<RemovedPhoneSignOut> } {
    const { access, devices, revoke } = this.deps
    const { accountPhone, deviceId } = device
    // A damaged record names no sign-in to end.
    const phones = accountPhone?.sessionId ? access()?.phones : undefined
    if (!accountPhone || !phones) {
      return { revoked: revoke(device) }
    }
    const signOut = phones.remove(accountPhone)
    // Not every caller waits for it.
    signOut.catch((error: unknown) => console.warn('[phone-access] sign-out failed', error))
    return { revoked: !devices().some((each) => each.deviceId === deviceId), signOut }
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
