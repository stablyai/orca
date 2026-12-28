import { net, session, type Session } from 'electron'
import { fetchWithElectronClientRequest } from './electron-client-request-fetch'

/** net.fetch rejects manual redirects; expose each hop so callers can validate its destination. `targetSession` carries the request on that session's proxy route. */
export async function fetchWithElectronManualRedirects(
  url: string,
  init: RequestInit = {},
  targetSession?: Session
): Promise<Response> {
  return fetchWithElectronClientRequest(
    new Request(url, { signal: init.signal, redirect: 'manual', credentials: 'omit' }),
    net,
    targetSession ?? session.defaultSession,
    'omit'
  )
}
