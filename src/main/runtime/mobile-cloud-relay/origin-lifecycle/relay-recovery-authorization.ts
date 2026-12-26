import { MOBILE_RELAY_CLOSE_CODE } from '../../../../shared/remote-runtime/relay/mobile-relay-close-codes'
import { RelayHttpError } from '../director/relay-http-client'

/** Whether the relay token must be renewed before the next recovery attempt re-asks the director. */
export class RelayRecoveryAuthorization {
  private stale = false
  private unauthorized = 0

  // The broker's renewal is single-flight, so a renewal timer firing alongside shares one exchange.
  constructor(private readonly renew: (() => Promise<boolean>) | undefined) {}

  noteClose(code: number): void {
    this.stale ||= code === MOBILE_RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL
  }

  /** A token renewed elsewhere (the renewal timer) needs no second exchange. */
  renewed(): void {
    this.stale = false
  }

  // Every episode starts a fresh 401 streak, however the last one ended (re-assign or a control
  // restored without one), so an old refusal never makes a new episode's first 401 final.
  beginEpisode(): void {
    this.unauthorized = 0
  }

  /**
   * A director 401 is a stale relay token: true when renewing it may let the retry succeed. A
   * second 401 in a row came after a renewal, so another one would not help.
   */
  noteFailure(error: unknown): boolean {
    const is401 = error instanceof RelayHttpError && error.statusCode === 401
    this.unauthorized = is401 ? this.unauthorized + 1 : 0
    const refreshable = is401 && Boolean(this.renew) && this.unauthorized === 1
    this.stale ||= refreshable
    return refreshable
  }

  /** Renews a stale token; throws on failure so the attempt backs off instead of re-assigning. */
  async renewIfStale(assertCurrent: () => void): Promise<void> {
    if (!this.stale || !this.renew) {
      return
    }
    const renewed = await this.renew()
    assertCurrent()
    if (!renewed) {
      throw new Error('relay_authorization_refresh_failed')
    }
    this.stale = false
  }
}
