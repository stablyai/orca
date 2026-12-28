import {
  DesktopHttpFetchParamsSchema,
  isTextualContentType,
  type DesktopHttpFetchResult
} from '../../shared/backend/desktop-http-contract'
import { readFetchResponseBytesWithinLimit } from '../../shared/network/fetch-response-body'
import { getMainHttpClient } from '../network/http-client'
import { createSavedProxyApplication } from '../network/bounded-proxy-application'
import {
  applyElectronProxySettings,
  ensureElectronProxyFromEnvironment
} from '../network/proxy-settings'

const proxy = createSavedProxyApplication(async (settings) => {
  await applyElectronProxySettings(settings)
  return true
})

export const applySavedProxySettings = proxy.apply

/** Runs a backend integration request on main's Chromium session so proxy, PAC, proxy sign-in and OS certificates apply. */
export async function relayDesktopHttpFetch(
  rawParams: unknown,
  signal: AbortSignal
): Promise<DesktopHttpFetchResult> {
  const params = DesktopHttpFetchParamsSchema.parse(rawParams)
  await proxy.wait(signal)
  const httpClient = getMainHttpClient()
  const proxySession = httpClient.proxySession()
  await ensureElectronProxyFromEnvironment({
    ...(proxySession ? { proxySession } : {}),
    probeUrl: params.url
  }).catch(() => {})
  const controller = new AbortController()
  try {
    const response = await httpClient.fetch(params.url, {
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
