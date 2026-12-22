import {
  agentSessionFailureFact,
  providerDiagnostic,
  type AgentSessionFailureFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { piHttpErrorStatus, piUsageLimitFailure } from './rpc-usage-limit'

export const MISSING_KEY_PREFIX = 'No API key found for '
const OAUTH_REFRESH_PREFIX = 'OAuth refresh failed for '
const DEAD_OAUTH_GRANT = /invalid_grant|invalid_token|unauthorized_client|\brevoked\b/i
const TEMPORARY_OAUTH_FAILURE =
  /timeout|network|fetch failed|ECONN(?:REFUSED|RESET)|ETIMEDOUT|ETIMEOUT|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|FailedToOpenSocket|EAI_AGAIN|socket hang up|\b(?:408|425|429|5\d{2})\b|rate.?limit|too many requests|temporar|unavailable|forbidden|permission_denied|cloudflare|captcha/i

function hasExpiredRefreshToken(error: string): boolean {
  let refreshToken = false
  // Consume bounded tokens once rather than searching the remaining suffix at every token.
  for (const [part] of error.matchAll(/refresh[\s_]?token|expired|[\r\n\u2028\u2029]/gi)) {
    if (part.toLowerCase() === 'expired') {
      if (refreshToken) {
        return true
      }
    } else {
      refreshToken = part.length > 1
    }
  }
  return false
}

/** A provider's HTTP 401 proves Pi sign-out only when Pi's /login saved that provider's credential. */
export function isPiProviderUnauthorized(error: string): boolean {
  return !error.startsWith(OAUTH_REFRESH_PREFIX) && piHttpErrorStatus(error) === 401
}

export function piRpcFailureFact(
  error: string,
  fallback: 'providerResponseFailed',
  externalCredential?: boolean
): AgentSessionFailureFact & {
  kind: 'notSignedIn' | 'providerResponseFailed' | 'usageLimitReached'
}
export function piRpcFailureFact<K extends 'providerRejected'>(
  error: string,
  fallback: K,
  externalCredential?: boolean
): AgentSessionFailureFact & { kind: 'notSignedIn' | K }
export function piRpcFailureFact(
  error: string,
  fallback: 'providerRejected' | 'providerResponseFailed',
  externalCredential = false
): AgentSessionFailureFact {
  const signInRequired =
    error.startsWith(MISSING_KEY_PREFIX) ||
    (error.startsWith('Authentication failed for ') && error.includes("Run '/login ")) ||
    (error.startsWith(OAUTH_REFRESH_PREFIX) &&
      (DEAD_OAUTH_GRANT.test(error) ||
        hasExpiredRefreshToken(error) ||
        (/\b401\b/.test(error) && !TEMPORARY_OAUTH_FAILURE.test(error)))) ||
    (!externalCredential && isPiProviderUnauthorized(error))
  if (signInRequired) {
    return agentSessionFailureFact('notSignedIn', {
      detail: providerDiagnostic(error, 'log')
    })
  }
  if (fallback === 'providerResponseFailed') {
    const usageLimit = piUsageLimitFailure(error)
    if (usageLimit) {
      return usageLimit
    }
  }
  return agentSessionFailureFact(fallback, {
    detail: providerDiagnostic(error, 'person')
  })
}
