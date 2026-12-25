import { getMainHttpClient } from '../network/http-client'

/** Independent AI services: when none answers, the network is down, not one provider. */
const PROBE_URLS = [
  'https://oauth2.googleapis.com/',
  'https://api.openai.com/',
  'https://api.anthropic.com/'
] as const
const PROBE_TIMEOUT_MS = 8_000

/** True when any AI service answers at all; an HTTP error still proves the route works. */
export async function modelServicesReachable(
  fetchUrl: (url: string, init: RequestInit) => Promise<Response> = (url, init) =>
    getMainHttpClient().fetch(url, init),
  timeoutMs = PROBE_TIMEOUT_MS
): Promise<boolean> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)
  try {
    await Promise.any(
      PROBE_URLS.map(async (url) => {
        const response = await fetchUrl(url, {
          method: 'HEAD',
          redirect: 'manual',
          signal: abort.signal
        })
        await response.body?.cancel().catch(() => {})
      })
    )
    return true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
    abort.abort()
  }
}
