import { net, session, type Session } from 'electron'
import { fetchWithElectronClientRequest } from './electron-client-request-fetch'

/** net.fetch rejects manual redirects; expose each hop so callers can validate its destination. `targetSession` carries the request on that session's proxy route. */
export async function fetchWithElectronManualRedirects(
  url: string,
  init: RequestInit = {},
  targetSession?: Session
): Promise<Response> {
  return fetchWithElectronClientRequest(
    new Request(url, {
      headers: init.headers,
      signal: init.signal,
      redirect: 'manual',
      credentials: 'omit'
    }),
    {
      request: (options) => net.request(options),
      proxySession: targetSession ?? session.defaultSession,
      credentialsMode: 'omit'
    }
  )
}
