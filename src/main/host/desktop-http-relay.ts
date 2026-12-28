import {
  DESKTOP_TELEMETRY_BATCH_URL,
  DesktopHttpFetchParamsSchema,
  DesktopTelemetryHttpFetchParamsSchema,
  isTextualContentType,
  type DesktopHttpFetchResult
} from '../../shared/backend/desktop-http-contract'
import {
  abortSignalReason,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { readFetchResponseBytesWithinLimit } from '../../shared/network/fetch-response-body'
import { getMainHttpClient } from '../network/http-client'
import type { NetworkProxySettings } from '../../shared/network/network-proxy'
import {
  applyElectronProxySettings,
  ensureElectronProxyFromEnvironment
} from '../network/proxy-settings'

let savedProxyApplied: Promise<boolean> = Promise.resolve(true)
let savedProxySettings: NetworkProxySettings | null = null
let savedProxyAppliedForRun: Promise<boolean> | null = null
let savedProxySettingsForRun: NetworkProxySettings | null = null
let savedProxyRetryInFlight: Promise<boolean> | null = null
let savedProxyRunArrival = Promise.withResolvers<void>()

/** Resets telemetry's saved-proxy gate for a newly started runtime backend process. */
export function beginSavedProxyWaitForBackendRun(): void {
  const previous = savedProxyRunArrival
  savedProxyAppliedForRun = null
  savedProxySettingsForRun = null
  savedProxyRetryInFlight = null
  savedProxyRunArrival = Promise.withResolvers<void>()
  previous.resolve()
}

/** Applies the backend's saved proxy; relayed requests wait for it and fail closed on setup failure. */
export function applySavedProxySettings(settings: NetworkProxySettings): Promise<boolean> {
  savedProxySettings = settings
  savedProxySettingsForRun = settings
  const applied = applyElectronProxySettings(settings).then(
    (result) => {
      if (result.source === 'invalid-settings') {
        console.warn('[proxy] persisted proxy settings are invalid; using direct networking')
      }
      return true
    },
    () => {
      console.warn('[proxy] Failed to apply network proxy settings')
      return false
    }
  )
  savedProxyApplied = applied
  savedProxyAppliedForRun = applied
  savedProxyRetryInFlight = null
  savedProxyRunArrival.resolve()
  return applied
}

/**
 * Waits until main finishes applying this backend run's saved proxy settings.
 * Wait ends when applySavedProxySettings settles for this run (success, including invalid-settings
 * direct fallback as in normal mode, or failure after one shared retry -> fail closed) or when
 * signal aborts (request cancel/timeout, telemetry shutdown deadline, or backend control disconnect).
 */
export async function waitForSavedProxyAppliedForRun(signal: AbortSignal): Promise<void> {
  let didWaitOnRetry = false
  while (true) {
    if (signal.aborted) {
      throw abortSignalReason(signal)
    }
    const pending = savedProxyAppliedForRun
    if (!pending) {
      await waitForPromiseWithSignal(savedProxyRunArrival.promise, signal)
      continue
    }
    const wasRetry = pending === savedProxyRetryInFlight
    const applied = await waitForPromiseWithSignal(pending, signal)
    if (savedProxyAppliedForRun !== pending) {
      continue
    }
    if (applied) {
      return
    }
    if (wasRetry || didWaitOnRetry || !savedProxySettingsForRun) {
      throw new Error('Orca could not apply the saved network proxy.')
    }
    // One shared retry per failed apply so transient proxy errors recover without a backend restart.
    didWaitOnRetry = true
    const retried = applySavedProxySettings(savedProxySettingsForRun)
    savedProxyRetryInFlight = retried
    void retried.finally(() => {
      if (savedProxyRetryInFlight === retried) {
        savedProxyRetryInFlight = null
      }
    })
  }
}

export async function readRelayedResponse(
  response: Response,
  maxBytes: number,
  options?: { omitSetCookie?: boolean }
): Promise<DesktopHttpFetchResult> {
  const bytes = await readFetchResponseBytesWithinLimit(response, maxBytes)
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const text = isTextualContentType(response.headers.get('content-type'))
  const headers = [...response.headers.entries()].filter(
    ([name]) => !options?.omitSetCookie || name.toLowerCase() !== 'set-cookie'
  )
  return {
    status: response.status,
    statusText: response.statusText,
    url: response.url,
    redirected: response.redirected,
    headers,
    body: buffer.toString(text ? 'utf8' : 'base64'),
    bodyEncoding: text ? 'text' : 'base64'
  }
}

/** Runs a backend integration request on main's Chromium session so proxy, PAC, proxy sign-in and OS certificates apply. */
export async function relayDesktopHttpFetch(
  rawParams: unknown,
  signal: AbortSignal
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
