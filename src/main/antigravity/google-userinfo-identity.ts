import { readFetchResponseJsonWithinLimit } from '../../shared/network/fetch-response-body'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { getMainHttpClient } from '../network/http-client'
import type { ResolvedAntigravityAccountProxy } from './antigravity-account-proxy-env'
import {
  readGoogleIdentityClaims,
  type AntigravityCredentialIdentity
} from './native-credential-codec'

const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo'
const REJECTED =
  'Google rejected the current Antigravity credential. Run agy once to refresh it, then save again.'
const UNCONFIRMED = 'Google did not confirm the signed-in Antigravity account; nothing was saved.'

/** Chromium SOCKS5 resolves DNS remotely; map socks5h:// to socks5:// only for Electron proxy fetch. */
function electronProxyUrl(proxyUrl: string): string {
  return proxyUrl.startsWith('socks5h://')
    ? `socks5://${proxyUrl.slice('socks5h://'.length)}`
    : proxyUrl
}

export async function fetchGoogleIdentity(
  accessToken: string,
  proxy?: ResolvedAntigravityAccountProxy | null
): Promise<AntigravityCredentialIdentity> {
  if (proxy?.kind === 'invalid') {
    throw new Error(proxy.message)
  }
  const client = getMainHttpClient()
  const requestInit: RequestInit = {
    headers: { Authorization: `Bearer ${accessToken}` },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000)
  }
  let response: Response
  if (proxy?.kind === 'configured') {
    if (!client.fetchThroughProxy) {
      // Fail closed: never fall back to unproxied fetch when a dedicated account proxy is bound.
      throw new Error('Cannot verify Google identity through the configured proxy on this host.')
    }
    try {
      response = await client.fetchThroughProxy(
        {
          httpProxyUrl: electronProxyUrl(proxy.proxyUrl),
          ...(proxy.bypassRules.length > 0
            ? { httpProxyBypassRules: proxy.bypassRules.join(';') }
            : {})
        },
        USERINFO_URL,
        requestInit
      )
    } catch {
      throw new Error(
        'Could not reach Google through the configured proxy to identify the Antigravity account; nothing was saved.'
      )
    }
  } else {
    try {
      response = await client.fetch(USERINFO_URL, requestInit)
    } catch {
      throw new Error(
        'Could not reach Google to identify the Antigravity account; nothing was saved.'
      )
    }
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
