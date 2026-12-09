import {
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
  type OutgoingHttpHeaders
} from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import {
  buildProxyAuthorizationHeader,
  HttpConnectProxyAgent,
  unbracketHost
} from '../../shared/network/websocket/env-proxy-websocket-agent'
import { NULL_BODY_STATUSES } from './readable-web-body'

const DEFAULT_USER_AGENT = 'node'
const DEFAULT_IDLE_TIMEOUT_MS = 300_000
export const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export const abortReason = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')

function toManagedWebBody(
  response: IncomingMessage,
  req: ClientRequest,
  cleanup: () => void
): ReadableStream<Uint8Array> {
  const chunks: AsyncIterator<Uint8Array> = response[Symbol.asyncIterator]()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await chunks.next()
        if (done) {
          cleanup()
          controller.close()
        } else {
          controller.enqueue(value)
        }
      } catch (error) {
        cleanup()
        controller.error(error)
      }
    },
    cancel() {
      response.destroy()
      req.destroy()
      cleanup()
    }
  })
}

function openProxiedRequest(
  proxyUrl: URL,
  targetUrl: URL,
  method: string,
  headers: Headers
): { req: ClientRequest; agent: HttpConnectProxyAgent | null } {
  const outgoingHeaders: OutgoingHttpHeaders = Object.fromEntries(headers)
  // node:http does not auto-decompress responses like undici; avoid compressed payloads unless requested.
  outgoingHeaders['accept-encoding'] ??= 'identity'
  outgoingHeaders['user-agent'] ??= DEFAULT_USER_AGENT
  if (targetUrl.protocol === 'https:') {
    // Proxy credentials belong only on the CONNECT handshake, never inside the tunneled request.
    delete outgoingHeaders['proxy-authorization']
    const agent = new HttpConnectProxyAgent(proxyUrl, targetUrl)
    const req = httpsRequest(targetUrl, {
      agent,
      port: targetUrl.port ? Number(targetUrl.port) : 443,
      method,
      headers: outgoingHeaders
    })
    return { req, agent }
  }
  const proxyHost = unbracketHost(proxyUrl.hostname)
  const proxyPort = proxyUrl.port
    ? Number(proxyUrl.port)
    : proxyUrl.protocol === 'https:'
      ? 443
      : 80
  const absoluteTarget = new URL(targetUrl.href)
  absoluteTarget.hash = ''
  outgoingHeaders.host ??= targetUrl.host
  const proxyAuth = buildProxyAuthorizationHeader(proxyUrl)
  if (proxyAuth) {
    outgoingHeaders['proxy-authorization'] = proxyAuth
  } else {
    delete outgoingHeaders['proxy-authorization']
  }
  // agent: false prevents recursive proxying under NODE_USE_ENV_PROXY=1.
  const requestOptions = {
    host: proxyHost,
    port: proxyPort,
    method,
    path: absoluteTarget.href,
    headers: outgoingHeaders,
    agent: false as const
  }
  const req =
    proxyUrl.protocol === 'https:'
      ? httpsRequest({ ...requestOptions, servername: isIP(proxyHost) ? '' : proxyHost })
      : httpRequest(requestOptions)
  return { req, agent: null }
}

export function sendProxiedHttpRequest(
  proxyUrl: URL,
  targetUrl: URL,
  options: {
    method: string
    headers: Headers
    body: Uint8Array<ArrayBuffer> | undefined
    signal: AbortSignal | undefined
    rejectRedirect: boolean
  }
): Promise<Response> {
  const { method, headers, body, signal, rejectRedirect } = options
  if (signal?.aborted) {
    return Promise.reject(abortReason(signal))
  }
  const { req, agent } = openProxiedRequest(proxyUrl, targetUrl, method, headers)
  return new Promise<Response>((resolve, reject) => {
    let settled = false
    let cleaned = false
    let activeResponse: IncomingMessage | null = null

    const cleanup = (): void => {
      if (cleaned) {
        return
      }
      cleaned = true
      signal?.removeEventListener('abort', onAbort)
      agent?.destroy()
    }

    const fail = (error: unknown): void => {
      cleanup()
      if (!settled) {
        settled = true
        reject(error)
      }
    }

    const onAbort = (): void => {
      const reason = abortReason(signal!)
      const destroyError = reason instanceof Error ? reason : new Error(String(reason))
      activeResponse?.destroy(destroyError)
      req.destroy(destroyError)
      fail(reason)
    }

    signal?.addEventListener('abort', onAbort, { once: true })
    // Matches undici's default headers/body idle timeout so callers without a signal cannot hang forever.
    req.setTimeout(DEFAULT_IDLE_TIMEOUT_MS, () => {
      const error = new Error(`Proxied request timed out after ${DEFAULT_IDLE_TIMEOUT_MS}ms`)
      activeResponse?.destroy(error)
      req.destroy(error)
      fail(error)
    })
    req.on('error', (error) => {
      activeResponse?.destroy(error)
      fail(error)
    })
    req.once('response', (response) => {
      if (settled) {
        response.destroy()
        return
      }
      activeResponse = response
      const status = response.statusCode ?? 0
      if (rejectRedirect && REDIRECT_STATUSES.has(status)) {
        response.destroy()
        req.destroy()
        fail(new TypeError(`Unexpected redirect (${status})`))
        return
      }
      try {
        const responseHeaders = new Headers()
        for (let i = 0; i < response.rawHeaders.length; i += 2) {
          responseHeaders.append(response.rawHeaders[i]!, response.rawHeaders[i + 1]!)
        }
        const bodyless = NULL_BODY_STATUSES.has(status) || method === 'HEAD'
        const webResponse = new Response(
          bodyless ? null : toManagedWebBody(response, req, cleanup),
          { headers: responseHeaders, status, statusText: response.statusMessage }
        )
        if (bodyless) {
          response.once('end', cleanup)
          response.once('close', cleanup)
          response.once('error', cleanup)
          response.resume()
        }
        settled = true
        resolve(webResponse)
      } catch (error) {
        response.destroy()
        req.destroy()
        fail(error)
      }
    })
    req.end(body)
  })
}
