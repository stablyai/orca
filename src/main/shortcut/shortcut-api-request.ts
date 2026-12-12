import { getMainHttpClient } from '../network/http-client'
import { ensureElectronProxyFromEnvironment } from '../network/proxy-settings'
import { readFetchResponseJsonWithinLimit } from '../../shared/network/fetch-response-body'

const SHORTCUT_API_BASE_URL = 'https://api.app.shortcut.com'
const REQUEST_TIMEOUT_MS = 15_000

export class ShortcutApiError extends Error {
  constructor(readonly status: number) {
    super(`Shortcut request failed (${status})`)
  }
}

/** GET only: hover cards never write to Shortcut. */
export async function shortcutGet<T>(token: string, path: string): Promise<T> {
  const url = `${SHORTCUT_API_BASE_URL}${path}`
  const httpClient = getMainHttpClient()
  const proxySession = httpClient.proxySession()
  await ensureElectronProxyFromEnvironment({
    ...(proxySession ? { proxySession } : {}),
    probeUrl: url
  }).catch(() => undefined)
  const response = await httpClient.fetch(url, {
    headers: { Accept: 'application/json', 'Shortcut-Token': token, 'User-Agent': 'Orca' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new ShortcutApiError(response.status)
  }
  return readFetchResponseJsonWithinLimit<T>(response)
}
