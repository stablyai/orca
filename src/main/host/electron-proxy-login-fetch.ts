import { Readable, Writable } from 'node:stream'
import { net, type Session } from 'electron'
import { getElectronProxyCredentialsForChallenge } from '../network/electron-proxy-credentials'
import { NULL_BODY_STATUSES, toWebBody } from '../network/readable-web-body'

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')
}

/** Mirror Electron net.fetch with proxy login support; its internal request cancels challenges without a listener. */
export function fetchWithProxyLogin(
  request: Request,
  proxySession: Session,
  credentialsMode?: RequestCredentials
): Promise<Response> {
  const { signal } = request
  if (signal.aborted) {
    void request.body?.cancel(abortReason(signal)).catch(() => {})
    return Promise.reject(abortReason(signal))
  }
  return new Promise((resolve, reject) => {
    const origin = request.headers.get('origin') ?? undefined
    const effectiveCredentials = credentialsMode ?? request.credentials
    const native = net.request({
      session: proxySession,
      method: request.method,
      url: request.url,
      origin,
      credentials:
        effectiveCredentials === 'same-origin' && !origin ? 'include' : effectiveCredentials,
      cache: request.cache,
      referrerPolicy: request.referrerPolicy,
      redirect: request.redirect
    })
    let aborted = false
    signal.addEventListener(
      'abort',
      () => {
        aborted = true
        reject(abortReason(signal))
        void request.body?.cancel(abortReason(signal)).catch(() => {})
        native.abort()
      },
      { once: true }
    )
    let challenged = false
    native.on('login', (authInfo, callback) => {
      // A repeat challenge means the proxy rejected the credentials; cancel rather than loop.
      const credentials = challenged
        ? null
        : getElectronProxyCredentialsForChallenge(proxySession, authInfo)
      challenged = true
      if (credentials) {
        callback(credentials.username, credentials.password)
      } else {
        callback()
      }
    })
    native.on('response', (response) => {
      if (aborted) {
        return
      }
      if (!(response instanceof Readable)) {
        native.abort()
        reject(new TypeError('Electron response is not a readable stream'))
        return
      }
      // Why: a throw here escapes through Electron's emitter and quits main (e.g. a proxy's status 0).
      try {
        const headers = new Headers()
        for (const [key, value] of Object.entries(response.headers)) {
          headers.set(key, Array.isArray(value) ? value.join(', ') : value)
        }
        const bodyless = NULL_BODY_STATUSES.has(response.statusCode) || request.method === 'HEAD'
        resolve(
          new Response(bodyless ? null : toWebBody(response), {
            headers,
            status: response.statusCode,
            statusText: response.statusMessage
          })
        )
      } catch (error) {
        native.abort()
        reject(error)
      }
    })
    native.on('error', reject)
    if (request.mode && (request.mode !== 'cors' || origin)) {
      native.setHeader('Sec-Fetch-Mode', request.mode)
    }
    for (const [key, value] of request.headers) {
      native.setHeader(key, value)
    }
    if (!request.body) {
      native.end()
    } else if (native instanceof Writable) {
      void request.body.pipeTo(Writable.toWeb(native)).then(() => native.end(), reject)
    } else {
      native.abort()
      reject(new TypeError('Electron request is not a writable stream'))
    }
  })
}
