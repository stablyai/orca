import {
  DesktopHttpFetchParamsSchema,
  isTextualContentType,
  type DesktopHttpFetchResult
} from '../../shared/backend/desktop-http-contract'
import { readFetchResponseBytesWithinLimit } from '../../shared/network/fetch-response-body'
import { getMainHttpClient } from '../network/http-client'
import { ensureElectronProxyFromEnvironment } from '../network/proxy-settings'

/** Fetches on main's Chromium session so proxy, PAC, proxy sign-in and OS certificates apply. */
export async function fetchWithMainSession(url: string, init: RequestInit): Promise<Response> {
  const httpClient = getMainHttpClient()
  const proxySession = httpClient.proxySession()
  await ensureElectronProxyFromEnvironment({
    ...(proxySession ? { proxySession } : {}),
    probeUrl: url
  }).catch(() => {})
  return httpClient.fetch(url, init)
}

/** Runs one backend integration request on main and returns the buffered reply. */
export async function relayDesktopHttpFetch(
  rawParams: unknown,
  signal: AbortSignal
): Promise<DesktopHttpFetchResult> {
  const params = DesktopHttpFetchParamsSchema.parse(rawParams)
  const controller = new AbortController()
  try {
    const response = await fetchWithMainSession(params.url, {
      method: params.method,
      headers: params.headers,
      body: params.body,
      redirect: params.redirect,
      signal: AbortSignal.any([signal, controller.signal])
    })
    const bytes = await readFetchResponseBytesWithinLimit(response, params.maxBytes)
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const text = isTextualContentType(response.headers.get('content-type'))
    return {
      status: response.status,
      statusText: response.statusText,
      url: response.url,
      redirected: response.redirected,
      headers: [...response.headers.entries()],
      body: buffer.toString(text ? 'utf8' : 'base64'),
      bodyEncoding: text ? 'text' : 'base64'
    }
  } finally {
    // Cancelling the web body alone can leave Chromium's native request unfinished.
    controller.abort()
  }
}
