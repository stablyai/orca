import type { UsageRateLimitFailureKind } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import { resolveEnvProxyForUrl } from '../../../../shared/network/websocket/env-proxy-websocket-agent'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { getMainHttpClient } from '../../../network/http-client'
import { ensureElectronProxyFromEnvironment } from '../../../network/proxy-settings'
import type { ClaudeCustomEndpointConfig } from './claude-non-subscription-auth'
import { readClaudeSettingsProxy } from './claude-settings-proxy'

const MAX_RESPONSE_BYTES = 512 * 1024
const MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1000

export type CustomEndpointFetchJsonResult =
  | { ok: true; payload: unknown }
  | {
      ok: false
      transient: boolean
      failureKind?: UsageRateLimitFailureKind
      retryAfterMs?: number | null
    }

function parseRetryAfterMs(header: string | null, now: number): number | null {
  if (!header) {
    return null
  }
  const trimmed = header.trim()
  if (!trimmed) {
    return null
  }
  if (/^\d+$/u.test(trimmed)) {
    const seconds = Number(trimmed)
    return Number.isFinite(seconds) && seconds > 0
      ? Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
      : null
  }
  const parsed = Date.parse(trimmed)
  if (!Number.isFinite(parsed) || parsed <= now) {
    return null
  }
  return Math.min(parsed - now, MAX_RETRY_AFTER_MS)
}

function abortErrorFor(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException('Request aborted', 'AbortError')
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(abortErrorFor(signal))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(abortErrorFor(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

async function readBoundedJson(
  response: Response,
  signal: AbortSignal
): Promise<CustomEndpointFetchJsonResult> {
  const declared = Number(response.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => undefined)
    return { ok: false, transient: false }
  }
  if (!response.body) {
    return { ok: false, transient: false }
  }
  const reader = response.body.getReader()
  const onAbort = (): void => {
    void reader.cancel().catch(() => undefined)
  }
  signal.addEventListener('abort', onAbort, { once: true })
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    for (;;) {
      if (signal.aborted) {
        return { ok: false, transient: true, failureKind: 'network' }
      }
      const { done, value } = await raceWithSignal(reader.read(), signal)
      // Deadline cancellation can settle reader.read() with { done: true }; treat abort as transient, not EOF.
      if (signal.aborted) {
        return { ok: false, transient: true, failureKind: 'network' }
      }
      if (done) {
        break
      }
      totalBytes += value.byteLength
      if (totalBytes > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined)
        return { ok: false, transient: false }
      }
      chunks.push(value)
    }
  } finally {
    signal.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
  const combined = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return { ok: true, payload: JSON.parse(new TextDecoder('utf-8').decode(combined)) }
  } catch {
    return { ok: false, transient: false }
  }
}

function isRedirectRejection(error: unknown): boolean {
  if (!(error instanceof TypeError)) {
    return false
  }
  if (/redirect/i.test(error.message)) {
    return true
  }
  return error.cause instanceof Error && /redirect/i.test(error.cause.message)
}

function cancelLateResponse(promise: Promise<Response>, signal: AbortSignal): Promise<Response> {
  return promise.then((response) => {
    if (signal.aborted) {
      void response.body?.cancel().catch(() => undefined)
    }
    return response
  })
}

/** Sends a deadline-bounded, redirect-disabled, size-capped GET JSON request to a custom relay. */
export async function requestCustomEndpointJson(
  url: string,
  endpoint: ClaudeCustomEndpointConfig,
  networkProxySettings: NetworkProxySettings | undefined,
  callerSignal: AbortSignal | undefined,
  timeoutMs: number
): Promise<CustomEndpointFetchJsonResult> {
  const client = getMainHttpClient()
  const requestSignal = abortSignalWithTimeout(callerSignal, timeoutMs)
  let accountProxy: NetworkProxySettings | null
  try {
    accountProxy = await raceWithSignal(
      readClaudeSettingsProxy(
        endpoint.configDir,
        client.fetchThroughProxy ? networkProxySettings : undefined
      ),
      requestSignal
    )
  } catch {
    return { ok: false, transient: true, failureKind: 'network' }
  }

  // Headless client.fetch does not apply saved networkProxySettings, so route via fetchThroughProxy there.
  const proxyToUse = accountProxy?.httpProxyUrl
    ? accountProxy
    : client.appliesConfiguredProxy === false && networkProxySettings?.httpProxyUrl
      ? networkProxySettings
      : null
  const isPlainHttp = url.startsWith('http://')
  if (isPlainHttp && proxyToUse?.httpProxyUrl) {
    // Plaintext loopback relays must connect directly; never forward bearer tokens over a proxy route.
    return { ok: false, transient: false }
  }

  const requestInit: RequestInit = {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${endpoint.apiKey}`,
      Accept: 'application/json'
    },
    cache: 'no-store',
    // Never follow redirects so custom endpoint credentials cannot leak cross-origin.
    redirect: 'error',
    signal: requestSignal
  }

  let response: Response
  try {
    if (proxyToUse?.httpProxyUrl) {
      if (requestSignal.aborted || !client.fetchThroughProxy) {
        return { ok: false, transient: true, failureKind: 'network' }
      }
      response = await raceWithSignal(
        cancelLateResponse(client.fetchThroughProxy(proxyToUse, url, requestInit), requestSignal),
        requestSignal
      )
    } else {
      await raceWithSignal(
        ensureElectronProxyFromEnvironment({ probeUrl: url }).catch(() => {}),
        requestSignal
      )
      if (requestSignal.aborted) {
        return { ok: false, transient: true, failureKind: 'network' }
      }
      if (isPlainHttp) {
        if (resolveEnvProxyForUrl(url, process.env)) {
          return { ok: false, transient: false }
        }
        const session = client.proxySession()
        if (session) {
          const resolvedProxy = await raceWithSignal(session.resolveProxy(url), requestSignal)
          if (resolvedProxy.trim().toUpperCase() !== 'DIRECT') {
            return { ok: false, transient: false }
          }
        }
      }
      response = await raceWithSignal(
        cancelLateResponse(client.fetch(url, requestInit), requestSignal),
        requestSignal
      )
    }
  } catch (error) {
    if (isRedirectRejection(error)) {
      return { ok: false, transient: false }
    }
    return { ok: false, transient: true, failureKind: 'network' }
  }

  if (!response.ok) {
    const retryAfterMs =
      response.status === 429
        ? parseRetryAfterMs(response.headers.get('retry-after'), Date.now())
        : null
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 429) {
      return { ok: false, transient: true, failureKind: 'rate-limited', retryAfterMs }
    }
    // 501 Not Implemented means the relay does not expose this endpoint; treat as unsupported.
    if (response.status === 408 || (response.status >= 500 && response.status !== 501)) {
      return { ok: false, transient: true, failureKind: 'server' }
    }
    return { ok: false, transient: false }
  }

  try {
    return await readBoundedJson(response, requestSignal)
  } catch {
    return { ok: false, transient: true, failureKind: 'network' }
  }
}
