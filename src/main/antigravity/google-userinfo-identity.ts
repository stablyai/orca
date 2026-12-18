import { readFetchResponseJsonWithinLimit } from '../../shared/network/fetch-response-body'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { getMainHttpClient } from '../network/http-client'
import { HostCopyError } from '../../shared/host-copy/host-copy-error'
import {
  readGoogleIdentityClaims,
  type AntigravityCredentialIdentity
} from './native-credential-codec'

const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo'
const REJECTED =
  'Google rejected the current Antigravity credential. Run agy once to refresh it, then save again.'
const UNCONFIRMED = 'Google did not confirm the signed-in Antigravity account; nothing was saved.'

export async function fetchGoogleIdentity(
  accessToken: string,
  signal?: AbortSignal
): Promise<AntigravityCredentialIdentity> {
  let response: Response
  const timeout = AbortSignal.timeout(10_000)
  try {
    response = await getMainHttpClient().fetch(USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    })
  } catch {
    throw new HostCopyError('antigravityIdentifyUnreachable')
  }
  if (!response.ok) {
    await cancelUnreadResponseBody(response)
    throw new Error(response.status === 401 ? REJECTED : UNCONFIRMED)
  }
  const claims = await readFetchResponseJsonWithinLimit<unknown>(response, 16 * 1024).catch(
    () => null
  )
  const identity = readGoogleIdentityClaims(claims)
  if (!identity) {
    throw new Error(UNCONFIRMED)
  }
  return identity
}
