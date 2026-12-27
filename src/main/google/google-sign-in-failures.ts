// Why a Google sign-in failed after Google returned, in the words the CLI, the card and the tab show.
import { HOST_ACCOUNT_SIGN_IN_FAILURE_COPY } from '../../shared/agent-accounts/host-account-sign-in-types'
import type { HostCopyCode } from '../../shared/host-copy/host-copy'
import { HostCopyError } from '../../shared/host-copy/host-copy-error'
import { startSpan } from '../observability/tracer'
import { GoogleTokenError } from './google-token-endpoint'

// The English lives in HOST_COPY, so a client can show each failure in its own language.
const GOOGLE_SIGN_IN_FAILURES = {
  network: 'googleSignInNetwork',
  invalid_client: 'googleSignInInvalidClient',
  invalid_grant: 'googleSignInInvalidGrant',
  refused: 'googleSignInRefused',
  no_account: 'googleSignInNoAccount',
  no_refresh_token: 'googleSignInNoRefreshToken',
  save_failed: 'googleSignInSaveFailed'
} as const satisfies Record<string, HostCopyCode>

type GoogleSignInFailureCategory = keyof typeof GOOGLE_SIGN_IN_FAILURES | 'owner_silent'

/**
 * Logs the step and category only (never a code, token, account or address), to the console and to
 * the app's trace log, where a packaged app's user can find it.
 */
export function signInFailure(
  step: 'token exchange' | 'account' | 'save',
  category: GoogleSignInFailureCategory
): Error {
  startSpan('google.sign-in', { attributes: { step, category } }).fail(category)
  console.warn(`[google] sign-in failed at ${step}: ${category}`)
  // The flow codes a silent owner itself (ownerSilent).
  return category === 'owner_silent'
    ? new Error(HOST_ACCOUNT_SIGN_IN_FAILURE_COPY.ownerSilent)
    : new HostCopyError(GOOGLE_SIGN_IN_FAILURES[category])
}

export function exchangeFailureCategory(error: unknown): GoogleSignInFailureCategory {
  if (!(error instanceof GoogleTokenError)) {
    return 'network'
  }
  return error.code === 'invalid_client' || error.code === 'invalid_grant' ? error.code : 'refused'
}
