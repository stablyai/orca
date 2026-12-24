import { redactSocketEndpoint } from '../../diagnostics/connection/socket-event-debug'

const AUTH_RETRY_BUDGET = 3
// Pending requests reject with this once the host refuses the credential.
export const AUTH_REJECTED = 'Unauthorized — pairing may be revoked'

export type AuthRejectionSource = 'encrypted-reply' | 'handshake-error' | 'socket-close'

type AuthenticationRetryOptions = {
  endpoint: string
  stopLiveness: () => void
  emitWarning: (message: string, detail: string) => void
  retry: (reason: string) => void
  latchFailure: (reason: string) => void
}

export class RpcClientAuthenticationRetry {
  private rejectionCount = 0
  private verifiedRejectionCount = 0

  constructor(private readonly options: AuthenticationRetryOptions) {}

  accepted(): void {
    this.rejectionCount = 0
    this.verifiedRejectionCount = 0
  }

  hasVerifiedPairingRejection(): boolean {
    return this.verifiedRejectionCount >= AUTH_RETRY_BUDGET
  }

  reject(source: AuthRejectionSource, preserveRecovery = false): void {
    this.options.stopLiveness()
    this.rejectionCount++
    if (source === 'encrypted-reply') {
      this.verifiedRejectionCount++
    }
    if (this.rejectionCount < AUTH_RETRY_BUDGET) {
      console.log('[net] auth rejected — retrying handshake', {
        attempt: this.rejectionCount,
        budget: AUTH_RETRY_BUDGET,
        endpoint: redactSocketEndpoint(this.options.endpoint)
      })
      this.options.emitWarning(
        'Authentication rejected',
        `Retrying (${this.rejectionCount}/${AUTH_RETRY_BUDGET})`
      )
      if (!preserveRecovery) {
        this.options.retry(AUTH_REJECTED)
      }
      return
    }
    console.log('[net] auth rejected — budget exhausted, latching auth-failed', {
      attempt: this.rejectionCount,
      endpoint: redactSocketEndpoint(this.options.endpoint)
    })
    this.options.latchFailure(AUTH_REJECTED)
  }
}
