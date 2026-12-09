import * as http from 'node:http'
import * as https from 'node:https'
import { Readable } from 'node:stream'
import {
  buildConfiguredProxyEnv,
  type NetworkProxySettings
} from '../../shared/network/network-proxy'
import {
  HttpConnectProxyAgent,
  resolveEnvProxyUrlForWebSocket
} from '../../shared/network/websocket/env-proxy-websocket-agent'
import { readNetworkProxySettings } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import type { MainHttpClient } from '../network/http-client'

const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

async function encodeBody(body: BodyInit | null | undefined): Promise<Buffer | null> {
  if (body == null) {
    return null
  }
  if (typeof body === 'string') {
    return Buffer.from(body, 'utf-8')
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength)
  }
  if (body instanceof ArrayBuffer) {
    return Buffer.from(body)
  }
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength)
  }
  if (body instanceof URLSearchParams) {
    return Buffer.from(body.toString(), 'utf-8')
  }
  return Buffer.from(await new Response(body).arrayBuffer())
}

function buildHeadersRecord(initHeaders: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!initHeaders) {
    return out
  }
  new Headers(initHeaders).forEach((value, key) => {
    out[key] = value
  })
  return out
}

function proxyAuthorizationHeader(proxy: URL): string | null {
  if (!proxy.username && !proxy.password) {
    return null
  }
  const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`
  return `Basic ${Buffer.from(credentials, 'utf-8').toString('base64')}`
}

function sendViaProxyOnce(
  target: URL,
  proxy: URL,
  method: string,
  headers: Record<string, string>,
  body: Buffer | null,
  signal: AbortSignal | undefined
): Promise<Response> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Request aborted'))
      return
    }
    const isHttpsTarget = target.protocol === 'https:'
    const reqHeaders: Record<string, string> = { ...headers }
    if (
      body !== null &&
      !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')
    ) {
      reqHeaders['content-length'] = String(body.byteLength)
    }

    let req: http.ClientRequest
    if (isHttpsTarget) {
      const agent = new HttpConnectProxyAgent(proxy, target)
      req = https.request(target, { method, headers: reqHeaders, agent, signal })
    } else {
      const proxyAuth = proxyAuthorizationHeader(proxy)
      if (proxyAuth) {
        reqHeaders['proxy-authorization'] = proxyAuth
      }
      reqHeaders.host = target.host
      const port = proxy.port ? Number(proxy.port) : proxy.protocol === 'https:' ? 443 : 80
      const transport = proxy.protocol === 'https:' ? https : http
      req = transport.request({
        host: proxy.hostname,
        port,
        method,
        path: target.href,
        headers: reqHeaders,
        signal
      })
    }

    req.on('error', reject)
    req.on('response', (res) => {
      const status = res.statusCode ?? 500
      const responseHeaders = new Headers()
      for (const [key, value] of Object.entries(res.headers)) {
        if (Array.isArray(value)) {
          for (const item of value) {
            responseHeaders.append(key, item)
          }
        } else if (typeof value === 'string') {
          responseHeaders.set(key, value)
        }
      }
      const noBody = status === 204 || status === 205 || status === 304 || method === 'HEAD'
      if (noBody) {
        res.resume()
        resolve(
          new Response(null, {
            status,
            statusText: res.statusMessage ?? '',
            headers: responseHeaders
          })
        )
        return
      }
      const webStream = Readable.toWeb(res)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Node Readable.toWeb returns a Web ReadableStream accepted by global Response at runtime.
      resolve(
        new Response(webStream as unknown as ReadableStream, {
          status,
          statusText: res.statusMessage ?? '',
          headers: responseHeaders
        })
      )
    })

    if (body !== null) {
      req.write(body)
    }
    req.end()
  })
}

async function fetchWithProxySettings(
  settings: NetworkProxySettings | null,
  rawUrl: string,
  init?: RequestInit
): Promise<Response> {
  const env: NodeJS.ProcessEnv = settings
    ? { ...process.env, ...buildConfiguredProxyEnv(settings) }
    : process.env
  const redirectMode = init?.redirect ?? 'follow'
  let currentUrl = rawUrl
  let currentMethod = (init?.method ?? 'GET').toUpperCase()
  let currentHeaders = buildHeadersRecord(init?.headers)
  let currentBody = await encodeBody(init?.body)

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    let target: URL
    try {
      target = new URL(currentUrl)
    } catch {
      return globalThis.fetch(currentUrl, init)
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return globalThis.fetch(currentUrl, init)
    }
    const proxyUrl = resolveEnvProxyUrlForWebSocket(target, env)
    if (!proxyUrl) {
      return globalThis.fetch(currentUrl, {
        ...init,
        method: currentMethod,
        headers: currentHeaders,
        body: currentBody ? new Uint8Array(currentBody) : undefined
      })
    }
    const response = await sendViaProxyOnce(
      target,
      proxyUrl,
      currentMethod,
      currentHeaders,
      currentBody,
      init?.signal ?? undefined
    )
    const location = response.headers.get('location')
    if (redirectMode !== 'follow' || !REDIRECT_STATUSES.has(response.status) || !location) {
      return response
    }
    await response.body?.cancel().catch(() => {})
    const nextUrl = new URL(location, target)
    if (nextUrl.origin !== target.origin) {
      for (const key of Object.keys(currentHeaders)) {
        if (key.toLowerCase() === 'authorization' || key.toLowerCase() === 'cookie') {
          delete currentHeaders[key]
        }
      }
    }
    if (
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && currentMethod === 'POST')
    ) {
      currentMethod = 'GET'
      currentBody = null
    }
    currentUrl = nextUrl.href
  }
  throw new Error('Too many redirects')
}

/** Backend HTTP client that honors Orca's configured proxy settings and env proxy rules in plain Node. */
export const backendHttpClient: MainHttpClient = {
  fetch: (url, init) => fetchWithProxySettings(readNetworkProxySettings(), url, init),
  fetchThroughProxy: (proxy, url, init) => fetchWithProxySettings(proxy, url, init),
  proxySession: () => null
}
