import { Readable, Writable } from 'node:stream'
import type { ClientRequest, ClientRequestConstructorOptions, Session } from 'electron'
import { answerProxyLoginOnce } from '../network/electron-proxy-credentials'
import { NULL_BODY_STATUSES, toWebBody } from '../network/readable-web-body'
import { abortSignalReason } from '#shared/concurrency/abort-signal-reason'

// Why: matches net.fetch's toByteString; Headers rejects code points above 255 that Chromium can deliver.
function toHeaderByteString(value: string): string {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 255) {
      return Buffer.from(value, 'utf-8').toString('latin1')
    }
  }
  return value
}

function buildElectronResponseHeaders(
  raw: Record<string, string | string[]>,
  fallbackLocation?: string
): Headers {
  const headers = new Headers()
  for (const [key, value] of Object.entries(raw)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, toHeaderByteString(item))
      }
    } else {
      headers.append(key, toHeaderByteString(value))
    }
  }
  if (fallbackLocation && !headers.has('location')) {
    headers.set('location', fallbackLocation)
  }
  return headers
}

export type ElectronRequestFactory = (options: ClientRequestConstructorOptions) => ClientRequest

/** Mirror Electron net.fetch with proxy login and manual-redirect support; net.fetch cancels both. */
export function fetchWithElectronClientRequest(
  request: Request,
  transport: {
    request: ElectronRequestFactory
    proxySession?: Session
    // Bun's Request drops init.credentials, so callers pass the mode explicitly.
    credentialsMode?: RequestCredentials
    maxBytes?: number
    streamUpload?: boolean
  }
): Promise<Response> {
  const { proxySession, credentialsMode, maxBytes } = transport
  const { signal } = request
  if (signal.aborted) {
    void request.body?.cancel(abortSignalReason(signal)).catch(() => {})
    return Promise.reject(abortSignalReason(signal))
  }
  return new Promise((resolve, reject) => {
    const origin = request.headers.get('origin') ?? undefined
    const effectiveCredentials = credentialsMode ?? request.credentials
    const native = transport.request({
      ...(proxySession ? { session: proxySession } : {}),
      method: request.method,
      url: request.url,
      origin,
      credentials:
        effectiveCredentials === 'same-origin' && !origin ? 'include' : effectiveCredentials,
      cache: request.cache,
      referrerPolicy: request.referrerPolicy,
      redirect: request.redirect
    })

    let settled = false
    const settle = (fn: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      signal.removeEventListener('abort', onPreResponseAbort)
      fn()
    }
    const onPreResponseAbort = (): void => {
      settle(() => reject(abortSignalReason(signal)))
      native.abort()
    }
    signal.addEventListener('abort', onPreResponseAbort, { once: true })
    if (proxySession) {
      answerProxyLoginOnce(native, proxySession)
    }
    if (request.redirect === 'manual') {
      native.on('redirect', (statusCode, _method, redirectUrl, responseHeaders) => {
        try {
          const headers = buildElectronResponseHeaders(responseHeaders, redirectUrl)
          const redirectResponse = new Response(null, { headers, status: statusCode })
          settle(() => resolve(redirectResponse))
          native.abort()
        } catch (error) {
          native.abort()
          settle(() => reject(error))
        }
      })
    }
    native.on('response', (response) => {
      if (!(response instanceof Readable)) {
        native.abort()
        settle(() => reject(new TypeError('Electron response is not a readable stream')))
        return
      }
      // Why: a throw here escapes through Electron's emitter and quits main (e.g. a proxy's status 0).
      try {
        const headers = buildElectronResponseHeaders(response.headers)
        const bodyless = NULL_BODY_STATUSES.has(response.statusCode) || request.method === 'HEAD'
        const body = bodyless ? null : toWebBody(response, () => native.abort(), maxBytes)
        const webResponse = new Response(body, {
          headers,
          status: response.statusCode,
          statusText: response.statusMessage
        })
        if (bodyless) {
          native.abort()
        } else {
          const onStreamAbort = (): void => {
            response.destroy(abortSignalReason(signal))
            native.abort()
          }
          signal.addEventListener('abort', onStreamAbort, { once: true })
          response.once('close', () => signal.removeEventListener('abort', onStreamAbort))
        }
        settle(() => resolve(webResponse))
      } catch (error) {
        native.abort()
        settle(() => reject(error))
      }
    })
    native.on('error', (error) => {
      settle(() => reject(error))
    })
    if (request.mode && (request.mode !== 'cors' || origin)) {
      native.setHeader('Sec-Fetch-Mode', request.mode)
    }
    for (const [key, value] of request.headers) {
      native.setHeader(key, value)
    }
    if (!request.body) {
      native.end()
    } else if (native instanceof Writable) {
      if (transport.streamUpload) {
        native.chunkedEncoding = true
      }
      void request.body
        .pipeTo(Writable.toWeb(native), transport.streamUpload ? { signal } : undefined)
        .then(
          () => native.end(),
          (error) => {
            settle(() => reject(error))
            if (transport.streamUpload) {
              native.abort()
            }
          }
        )
    } else {
      native.abort()
      settle(() => reject(new TypeError('Electron request is not a writable stream')))
    }
  })
}
