import { sha256 } from '@noble/hashes/sha256'
import { encodeBase64Url } from '../../../src/shared/text/base64-url'
import { randomBytes } from '../transport/encryption/e2ee'
import type { SignInProblem, SignInRequest, SignInResult } from './phone-account'
import type { SignInAttempt } from './phone-account-store'

export const SIGN_IN_RETURN_ADDRESS = 'orca://auth'
// Every phone sign-in of an account shares one profile at the service.
export const PHONE_PROFILE_ID = 'phone'
// The service takes 10 minutes for the page and 5 for its code.
const ATTEMPT_LIFE_MS = 15 * 60_000

export type SignInReturn = { state: string; code: string | null; error: string | null }

/** What the app must remember of one sign-in, and the page that starts it. */
export function newSignIn(
  serviceUrl: string,
  request: SignInRequest
): { attempt: SignInAttempt; pageUrl: string } {
  const secret = () => encodeBase64Url(randomBytes(32))
  const attempt = {
    state: secret(),
    nonce: secret(),
    codeVerifier: secret(),
    startedAt: Date.now()
  }
  const query = new URLSearchParams({
    client_id: 'orca-mobile',
    response_type: 'code',
    redirect_uri: SIGN_IN_RETURN_ADDRESS,
    scope: 'openid profile email offline_access',
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge: encodeBase64Url(sha256(attempt.codeVerifier)),
    code_challenge_method: 'S256',
    local_profile_id: PHONE_PROFILE_ID
  })
  if (request.method === 'company') {
    query.set('domain_hint', request.workEmail.slice(request.workEmail.lastIndexOf('@') + 1))
  } else if (request.method !== 'email') {
    query.set('provider', request.method)
  }
  return { attempt, pageUrl: `${serviceUrl}/v1/desktop/auth/authorize?${query.toString()}` }
}

export function isSignInReturn(url: string): boolean {
  return /^orca:\/\/auth\/?(?:[?#]|$)/i.test(url)
}

/** Null for any other address, and for one that names no sign-in. */
export function readSignInReturn(url: string): SignInReturn | null {
  if (!isSignInReturn(url)) {
    return null
  }
  const query = new URLSearchParams(url.split('#')[0].split('?')[1] ?? '')
  const state = query.get('state')
  return state ? { state, code: query.get('code'), error: query.get('error') } : null
}

/** Either way round, as the phone's clock can be corrected meanwhile. */
export function isLive({ startedAt }: SignInAttempt): boolean {
  return Math.abs(Date.now() - startedAt) < ATTEMPT_LIFE_MS
}

/** Any app can open our return address, so only the state this phone made counts. */
export function answersAttempt(attempt: SignInAttempt, returned: SignInReturn): boolean {
  return attempt.state === returned.state && isLive(attempt)
}

export function signInProblemOf(result: SignInResult): SignInProblem | null {
  return result === 'signed-in' || result === 'cancelled' ? null : result
}
