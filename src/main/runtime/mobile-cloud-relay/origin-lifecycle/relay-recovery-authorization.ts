import { MOBILE_RELAY_CLOSE_CODE } from '../../../../shared/remote-runtime/relay/mobile-relay-close-codes'
import { RelayHttpError } from '../director/relay-http-client'

/** Whether the relay token must be renewed before the next recovery attempt re-asks the director. */
export class RelayRecoveryAuthorization {
  private stale = false

  // The broker's renewal is single-flight, so a renewal timer firing alongside shares one exchange.
  constructor(private readonly renew: (() => Promise<boolean>) | undefined) {}

  noteClose(code: number): void {
    this.stale ||= code === MOBILE_RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL
  }

  /** A director 401 is a stale relay token: true when renewing it lets the retry succeed. */
  noteFailure(error: unknown): boolean {
    const refreshable =
      error instanceof RelayHttpError && error.statusCode === 401 && Boolean(this.renew)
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
