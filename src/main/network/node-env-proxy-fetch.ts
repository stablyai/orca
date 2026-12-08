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
  resolveEnvProxyForUrl,
  unbracketHost
} from '../../shared/network/websocket/env-proxy-websocket-agent'
import { NULL_BODY_STATUSES } from './readable-web-body'

const MAX_REDIRECTS = 20
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const CROSS_ORIGIN_STRIPPED_HEADERS = ['authorization', 'cookie', 'proxy-authorization'] as const
const BODY_HEADERS = [
  'content-length',
  'content-type',
  'content-encoding',
  'content-language',
  'content-location'
] as const

const abortReason = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')

function extractUrl(input: RequestInfo | URL): string | URL {
  return input instanceof URL || typeof input === 'string' ? input : input.url
}

function resolveHttpProxy(
  targetUrl: string | URL,
  env: Record<string, string | undefined>
): { proxyUrl: URL; targetUrl: URL } | null {
  const resolved = resolveEnvProxyForUrl(targetUrl, env)
  return resolved &&
    (resolved.targetUrl.protocol === 'http:' || resolved.targetUrl.protocol === 'https:')
    ? resolved
    : null
}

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

type ProxiedRequestOptions = {
  method: string
  headers: Headers
  body: Uint8Array<ArrayBuffer> | undefined
  signal: AbortSignal | undefined
  rejectRedirect: boolean
}

function openProxiedRequest(
  proxyUrl: URL,
  targetUrl: URL,
  method: string,
  headers: Headers
): { req: ClientRequest; agent: HttpConnectProxyAgent | null } {
  const outgoingHeaders: OutgoingHttpHeaders = {}
  headers.forEach((value, key) => {
    outgoingHeaders[key] = value
  })
  if (!headers.has('accept-encoding')) {
    outgoingHeaders['accept-encoding'] = 'identity'
  }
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
  if (!headers.has('host')) {
    outgoingHeaders.host = targetUrl.host
  }
  const proxyAuth = buildProxyAuthorizationHeader(proxyUrl)
  if (proxyAuth) {
    outgoingHeaders['proxy-authorization'] = proxyAuth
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

function sendProxiedRequest(
  proxyUrl: URL,
  targetUrl: URL,
  options: ProxiedRequestOptions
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
      fail(reason)
      activeResponse?.destroy(destroyError)
      req.destroy(destroyError)
    }

    signal?.addEventListener('abort', onAbort, { once: true })
    req.on('error', fail)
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
        if (bodyless) {
          response.once('end', cleanup)
          response.once('close', cleanup)
          response.once('error', cleanup)
          response.resume()
        }
        settled = true
        resolve(
          new Response(bodyless ? null : toManagedWebBody(response, req, cleanup), {
            headers: responseHeaders,
            status,
            statusText: response.statusMessage
          })
        )
      } catch (error) {
        response.destroy()
        req.destroy()
        fail(error)
      }
    })
    req.end(body)
  })
}

/** Headless Node fetch that honors HTTPS_PROXY / HTTP_PROXY / ALL_PROXY / NO_PROXY; unproxied requests use globalThis.fetch. */
export async function fetchWithNodeEnvProxy(
  input: RequestInfo | URL,
  init?: RequestInit,
  env: Record<string, string | undefined> = process.env
): Promise<Response> {
  const initialResolved = resolveHttpProxy(extractUrl(input), env)
  if (!initialResolved) {
    return globalThis.fetch(input, init)
  }

  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
  if (signal?.aborted) {
    throw abortReason(signal)
  }

  let request: Request
  if (input instanceof Request && init === undefined) {
    request = input
  } else if (init) {
    const { signal: _signal, ...requestInit } = init
    request = new Request(input, requestInit)
  } else {
    request = new Request(input)
  }

  let currentUrl = initialResolved.targetUrl
  let currentMethod = request.method.toUpperCase()
  const redirectMode = init?.redirect ?? request.redirect
  const headers = new Headers(request.headers)
  let body: Uint8Array<ArrayBuffer> | undefined =
    currentMethod === 'GET' || currentMethod === 'HEAD' || request.body === null
      ? undefined
      : new Uint8Array(await request.arrayBuffer())

  if (signal?.aborted) {
    throw abortReason(signal)
  }

  let resolved: { proxyUrl: URL; targetUrl: URL } | null = initialResolved
  for (let redirects = 0; ; redirects += 1) {
    const response = resolved
      ? await sendProxiedRequest(resolved.proxyUrl, resolved.targetUrl, {
          method: currentMethod,
          headers,
          body,
          signal,
          rejectRedirect: redirectMode === 'error'
        })
      : await globalThis.fetch(currentUrl, {
          method: currentMethod,
          headers,
          body,
          redirect: 'manual',
          signal
        })

    if (!REDIRECT_STATUSES.has(response.status)) {
      return response
    }
    if (redirectMode === 'error') {
      await response.body?.cancel().catch(() => undefined)
      throw new TypeError(`Unexpected redirect (${response.status})`)
    }
    const location = response.headers.get('location')
    if (redirectMode === 'manual' || !location) {
      return response
    }
    await response.body?.cancel().catch(() => undefined)
    if (redirects >= MAX_REDIRECTS) {
      throw new TypeError(`Too many redirects (>${MAX_REDIRECTS})`)
    }
    const nextUrl = new URL(location, currentUrl)
    if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') {
      throw new TypeError(`Unsupported redirect protocol: ${nextUrl.protocol}`)
    }
    if (nextUrl.origin !== currentUrl.origin) {
      for (const name of CROSS_ORIGIN_STRIPPED_HEADERS) {
        headers.delete(name)
      }
    }
    headers.delete('host')
    if (
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && currentMethod === 'POST')
    ) {
      currentMethod = 'GET'
      body = undefined
      for (const name of BODY_HEADERS) {
        headers.delete(name)
      }
    }
    currentUrl = nextUrl
    resolved = resolveHttpProxy(currentUrl, env)
  }
}
