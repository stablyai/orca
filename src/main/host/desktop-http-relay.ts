import {
  DesktopHttpFetchParamsSchema,
  isTextualContentType,
  type DesktopHttpFetchResult
} from '../../shared/backend/desktop-http-contract'
import { readFetchResponseBytesWithinLimit } from '../../shared/network/fetch-response-body'
import { getMainHttpClient } from '../network/http-client'
import type { NetworkProxySettings } from '../../shared/network/network-proxy'
import {
  applyElectronProxySettings,
  ensureElectronProxyFromEnvironment
} from '../network/proxy-settings'

let savedProxyApplied: Promise<boolean> = Promise.resolve(true)
let savedProxySettings: NetworkProxySettings | null = null

/** Applies the backend's saved proxy; relayed requests fail closed until it applies instead of going direct. */
export function applySavedProxySettings(settings: NetworkProxySettings): Promise<boolean> {
  savedProxySettings = settings
  savedProxyApplied = applyElectronProxySettings(settings).then(
    () => true,
    () => false
  )
  return savedProxyApplied
}

/** Runs a backend integration request on main's Chromium session so proxy, PAC, proxy sign-in and OS certificates apply. */
export async function relayDesktopHttpFetch(
  rawParams: unknown,
  signal: AbortSignal,
  options?: { credentials?: RequestCredentials }
): Promise<DesktopHttpFetchResult> {
  const params = DesktopHttpFetchParamsSchema.parse(rawParams)
  const lastApply = savedProxyApplied
  // One shared retry per failed apply, so a transient failure recovers without a backend restart.
  if (!(await lastApply) && savedProxyApplied === lastApply && savedProxySettings) {
    void applySavedProxySettings(savedProxySettings)
  }
  if (!(await savedProxyApplied)) {
    throw new Error('Orca could not apply the saved network proxy. Try again after it reconnects.')
  }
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
      ...(options?.credentials ? { credentials: options.credentials } : {}),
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
