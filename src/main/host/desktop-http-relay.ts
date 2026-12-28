import {
  DESKTOP_TELEMETRY_BATCH_URL,
  DesktopHttpFetchParamsSchema,
  DesktopTelemetryHttpFetchParamsSchema,
  isTextualContentType,
  type DesktopHttpFetchResult
} from '../../shared/backend/desktop-http-contract'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { readFetchResponseBytesWithinLimit } from '../../shared/network/fetch-response-body'
import { getMainHttpClient } from '../network/http-client'
import { createSavedProxyApplication } from '../network/bounded-proxy-application'
import {
  applyElectronProxySettings,
  ensureElectronProxyFromEnvironment
} from '../network/proxy-settings'

let savedProxyRunArrival = Promise.withResolvers<void>()

export function beginSavedProxyWaitForBackendRun(): void {
  const previous = savedProxyRunArrival
  savedProxyRunArrival = Promise.withResolvers<void>()
  previous.resolve()
}

async function waitForSavedProxyAppliedForRun(signal: AbortSignal): Promise<void> {
  while (true) {
    const run = savedProxyRunArrival
    await waitForPromiseWithSignal(run.promise, signal)
    if (run === savedProxyRunArrival) {
      await proxy.wait(signal)
      if (run === savedProxyRunArrival) {
        return
      }
    }
  }
}

async function readRelayedResponse(
  response: Response,
  maxBytes: number
): Promise<DesktopHttpFetchResult> {
  const bytes = await readFetchResponseBytesWithinLimit(response, maxBytes)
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
}
const proxy = createSavedProxyApplication(async (settings) => {
  await applyElectronProxySettings(settings)
  return true
})

export function applySavedProxySettings(
  settings: Parameters<typeof proxy.apply>[0]
): Promise<boolean> {
  const applied = proxy.apply(settings)
  savedProxyRunArrival.resolve()
  return applied
}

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
    return await readRelayedResponse(response, params.maxBytes)
  } finally {
    // Cancelling the web body alone can leave Chromium's native request unfinished.
    controller.abort()
  }
}

/** Runs a backend usage-data POST on main's Chromium session to the fixed batch endpoint with no redirects. */
export async function relayTelemetryHttpFetch(
  rawParams: unknown,
  signal: AbortSignal
): Promise<DesktopHttpFetchResult> {
  const params = DesktopTelemetryHttpFetchParamsSchema.parse(rawParams)
  await waitForSavedProxyAppliedForRun(signal)
  const httpClient = getMainHttpClient()
  const controller = new AbortController()
  try {
    const response = await httpClient.fetch(DESKTOP_TELEMETRY_BATCH_URL, {
      method: 'POST',
      headers: params.headers,
      body: params.body,
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.any([signal, controller.signal])
    })
    return await readRelayedResponse(response, params.maxBytes)
  } finally {
    // Cancelling the web body alone can leave Chromium's native request unfinished.
    controller.abort()
  }
}
