import { errorMessage } from '../../../shared/errors/error-message'
import { hostCopyEnglish, type HostCopyCode } from '../../../shared/host-copy/host-copy'
import { connectionFailure } from '../../network/connection-failure'

export class OrcaCloudRequestError extends Error {
  // Preserve the server error discriminator so callers can distinguish business 4xx outcomes.
  constructor(
    public readonly statusCode: number,
    public readonly errorCode?: string,
    public readonly retryAfterMs: number | null = null
  ) {
    super(`orca_cloud_request_failed_${statusCode}`)
    this.name = 'OrcaCloudRequestError'
  }
}

// Without an explicit rejection, a rotating credential may already be spent.
export function isAmbiguousCloudRequestFailure(error: unknown): boolean {
  return !(error instanceof OrcaCloudRequestError)
}

export function cloudSignInFailure(
  error: unknown,
  fallback = errorMessage(error)
): {
  error: string
  errorCode?: HostCopyCode
  errorParams?: Record<string, string>
} {
  const failure = connectionFailure(error)
  if (failure?.reason === 'tls_untrusted' && /^(?:net::)?[A-Z0-9_]{1,80}$/.test(failure.code)) {
    const errorCode = 'orcaAccountCertificateFailed'
    const errorParams = { code: failure.code }
    return { error: hostCopyEnglish(errorCode, errorParams), errorCode, errorParams }
  }
  return { error: fallback }
}
