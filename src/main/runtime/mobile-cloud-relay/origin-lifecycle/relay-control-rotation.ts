import type { RelayControlOrigin } from './relay-control-origin'
import type { RelayAssignment } from '../director/relay-http-client'
import { MOBILE_RELAY_CLOSE_CODE } from '#shared/remote-runtime/relay/mobile-relay-close-codes'
import { errorMessage } from '#shared/errors/error-message'
import { RelayControlClosedError } from '../control-channel/relay-control-client'
import { relayRenewalDelayMs } from '../session-lifecycle/relay-renewal-jitter'

type RotationOptions = {
  current: () => RelayControlOrigin | null
  available: () => boolean
  token: () => string | null
  assignment: () => RelayAssignment | null
  busy: () => boolean
  /** Moves off an assignment the relay refused; false when that has to be tried again. */
  replaceRefusedAssignment: (origin: RelayControlOrigin) => Promise<boolean>
  now?: () => number
  random?: () => number
}

export function isRefusedAssignment(error: unknown): boolean {
  return (
    error instanceof RelayControlClosedError &&
    error.closeCode === MOBILE_RELAY_CLOSE_CODE.WRONG_CELL
  )
}

export class RelayControlRotation {
  private timer: ReturnType<typeof setTimeout> | null = null
  constructor(private readonly options: RotationOptions) {}
  cancel(): void {
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = null
  }
  schedule(): void {
    this.cancel()
    const origin = this.options.current()
    if (!origin || !this.options.available()) {
      return
    }
    const delay = relayRenewalDelayMs(
      origin.controlLeaseExpiresAt,
      (this.options.now ?? Date.now)(),
      this.options.random ?? Math.random
    )
    this.timer = setTimeout(() => void this.rebind(origin), delay)
  }
  private async rebind(origin: RelayControlOrigin): Promise<void> {
    this.timer = null
    if (!this.options.available() || origin !== this.options.current()) {
      return
    }
    if (this.options.busy()) {
      this.timer = setTimeout(() => void this.rebind(origin), 5_000)
      return
    }
    const token = this.options.token()
    const assignment = this.options.assignment()
    if (!token || !assignment) {
      return
    }
    try {
      await origin.rebind(token, assignment)
      if (this.options.available() && origin === this.options.current()) {
        this.schedule()
      }
    } catch (error) {
      this.retry(origin, isRefusedAssignment(error))
    }
  }
  private retry(origin: RelayControlOrigin, refused: boolean): void {
    if (this.options.available() && origin === this.options.current()) {
      this.timer = setTimeout(
        () => void (refused ? this.replaceRefused(origin) : this.rebind(origin)),
        5_000 + Math.floor((this.options.random ?? Math.random)() * 10_001)
      )
    }
  }
  // The relay refuses every renewal at the old epoch, so repeating it only runs out the lease.
  private async replaceRefused(origin: RelayControlOrigin): Promise<void> {
    this.timer = null
    if (!this.options.available() || origin !== this.options.current()) {
      return
    }
    let replaced = false
    try {
      replaced = !this.options.busy() && (await this.options.replaceRefusedAssignment(origin))
    } catch (error) {
      console.warn('[relay] replacing a refused assignment failed:', errorMessage(error))
    }
    if (replaced) {
      this.schedule()
    } else if (!this.timer) {
      // A recovery that ran meanwhile may already have scheduled the next renewal.
      this.retry(origin, true)
    }
  }
}
