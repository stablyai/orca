import http from 'node:http'
import https from 'node:https'
import { createPinnedLookup, type PinnedEndpoint } from '../../../host/pinned-address-fetch'

const MAX_RETRY_AFTER_MS = 60_000

export type WebhookDeliveryAttemptResult = {
  ok: boolean
  status: number | null
  error: string | null
  retryable: boolean
  retryAfterMs?: number
}

export type WebhookPostFn = (args: {
  url: URL
  endpoints: PinnedEndpoint[]
  rawBody: string
  headers: Record<string, string>
  signal: AbortSignal
}) => Promise<WebhookDeliveryAttemptResult>

function parseRetryAfterMs(header: string | string[] | undefined): number | undefined {
  const raw = Array.isArray(header) ? header[0] : header
  if (!raw) {
    return undefined
  }
  const seconds = Number(raw.trim())
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
  }
  const dateMs = Date.parse(raw)
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), MAX_RETRY_AFTER_MS)
  }
  return undefined
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599)
}

export function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T | 'timeout' | 'aborted'> {
  if (signal?.aborted) {
    void promise.catch(() => undefined)
    return Promise.resolve('aborted')
  }
  if (timeoutMs <= 0) {
    void promise.catch(() => undefined)
    return Promise.resolve('timeout')
  }
  return new Promise<T | 'timeout' | 'aborted'>((resolve, reject) => {
    let settled = false
    const cleanup = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve('aborted')
    }
    const timer = setTimeout(() => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve('timeout')
    }, timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        resolve(value)
      },
      (error) => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        reject(error)
      }
    )
  })
}

export function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => undefined)
    return Promise.reject(new Error('aborted'))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

export const defaultPinnedWebhookPost: WebhookPostFn = ({
  url,
  endpoints,
  rawBody,
  headers,
  signal
}) => {
  if (signal.aborted) {
    return Promise.resolve({ ok: false, status: null, error: 'aborted', retryable: false })
  }
  const client = url.protocol === 'https:' ? https : http
  const bodyBytes = Buffer.byteLength(rawBody, 'utf8')
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: WebhookDeliveryAttemptResult): void => {
      if (settled) {
        return
      }
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolve(result)
    }

    const request = client.request(
      url,
      {
        method: 'POST',
        agent: false,
        lookup: createPinnedLookup(endpoints),
        headers: {
          ...headers,
          'Content-Length': String(bodyBytes),
          'User-Agent': 'Orca-Outbound-Webhooks/1'
        }
      },
      (response) => {
        const status = response.statusCode ?? 0
        const retryAfterMs = parseRetryAfterMs(response.headers['retry-after'])
        // Destroy immediately after reading headers so slow or stalled remote bodies never leak sockets.
        response.destroy()
        if (status >= 200 && status < 300) {
          finish({ ok: true, status, error: null, retryable: false })
          return
        }
        if (status >= 300 && status < 400) {
          finish({ ok: false, status, error: 'redirect_refused', retryable: false })
          return
        }
        finish({
          ok: false,
          status,
          error: `http_${status}`,
          retryable: isRetryableStatus(status),
          retryAfterMs
        })
      }
    )

    const onAbort = (): void => {
      request.destroy()
      const timedOut = signal.reason === 'attempt_timeout'
      finish({
        ok: false,
        status: null,
        error: timedOut ? 'timeout' : 'aborted',
        retryable: timedOut
      })
    }
    signal.addEventListener('abort', onAbort, { once: true })

    request.on('error', (error: NodeJS.ErrnoException) => {
      const code = error?.code
      const sanitized =
        code === 'ECONNREFUSED'
          ? 'connection_refused'
          : code === 'ETIMEDOUT'
            ? 'timeout'
            : code === 'ENOTFOUND' || code === 'EAI_AGAIN'
              ? 'dns_failed'
              : typeof code === 'string' && /TLS|CERT|SSL/i.test(code)
                ? 'tls_error'
                : 'network_error'
      finish({ ok: false, status: null, error: sanitized, retryable: sanitized !== 'tls_error' })
    })

    request.end(rawBody)
  })
}
