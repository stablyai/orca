import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { normalizeProxyCaPath } from '../../shared/network/network-proxy'
import { resolveEnvProxyForUrl } from '../../shared/network/websocket/env-proxy-websocket-agent'
import type { ProxyTlsCaConfig } from './node-env-proxy-agent-pool'
import { loadProxyCaBundle } from './proxy-ca-bundle'
import { abortReason, REDIRECT_STATUSES, sendProxiedHttpRequest } from './node-env-proxy-request'

const MAX_REDIRECTS = 20
const PROXY_KEYS = [
  'https_proxy',
  'HTTPS_PROXY',
  'http_proxy',
  'HTTP_PROXY',
  'all_proxy',
  'ALL_PROXY'
] as const
const BODY_HEADERS = [
  'content-length',
  'content-type',
  'content-encoding',
  'content-language',
  'content-location'
] as const

const hasEnvProxy = (env: Record<string, string | undefined>): boolean =>
  PROXY_KEYS.some((key) => Boolean(env[key]?.trim()))

function resolveHttpProxy(targetUrl: string | URL, env: Record<string, string | undefined>) {
  const resolved = resolveEnvProxyForUrl(targetUrl, env)
  return resolved &&
    (resolved.targetUrl.protocol === 'http:' || resolved.targetUrl.protocol === 'https:')
    ? resolved
    : null
}

function stampResponseMeta(response: Response, finalUrl: URL, redirected: boolean): Response {
  const clean = new URL(finalUrl.href)
  clean.hash = ''
  Object.defineProperties(response, {
    url: { value: clean.href },
    redirected: { value: redirected }
  })
  return response
}

function snapshotMutableBody(body: BodyInit | null | undefined): BodyInit | null | undefined {
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    const view =
      body instanceof ArrayBuffer
        ? new Uint8Array(body)
        : new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
    return new Uint8Array(view)
  }
  if (body instanceof URLSearchParams) {
    return new URLSearchParams(body)
  }
  if (body instanceof FormData) {
    const copy = new FormData()
    body.forEach((value, key) => copy.append(key, value))
    return copy
  }
  return body
}

async function readRequestBody(
  request: Request,
  signal?: AbortSignal
): Promise<Uint8Array<ArrayBuffer>> {
  if (!signal || request.body === null) {
    return new Uint8Array(await request.arrayBuffer())
  }
  const reader = request.body.getReader()
  if (signal.aborted) {
    await reader.cancel(abortReason(signal)).catch(() => undefined)
    throw abortReason(signal)
  }
  const onAbort = (): void => {
    void reader.cancel(abortReason(signal)).catch(() => undefined)
  }
  signal.addEventListener('abort', onAbort, { once: true })
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (signal.aborted) {
        throw abortReason(signal)
      }
      if (done) {
        break
      }
      chunks.push(value)
      total += value.byteLength
    }
  } finally {
    signal.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
  const combined = new Uint8Array(total)
  chunks.reduce((offset, chunk) => (combined.set(chunk, offset), offset + chunk.byteLength), 0)
  return combined
}

const dropsRedirectBody = (status: number, method: string): boolean =>
  (status === 303 && method !== 'GET' && method !== 'HEAD') ||
  ((status === 301 || status === 302) && method === 'POST')

function advanceRedirect(
  currentUrl: URL,
  currentMethod: string,
  headers: Headers,
  body: Uint8Array<ArrayBuffer> | undefined,
  status: number,
  location: string,
  hasUnreplayableBody: boolean
): { url: URL; method: string; body: Uint8Array<ArrayBuffer> | undefined } {
  const nextUrl = new URL(location, currentUrl)
  if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') {
    throw new TypeError(`Unsupported redirect protocol: ${nextUrl.protocol}`)
  }
  headers.delete('host')
  headers.delete('proxy-authorization')
  if (nextUrl.origin !== currentUrl.origin) {
    headers.delete('authorization')
    headers.delete('cookie')
  }
  if (dropsRedirectBody(status, currentMethod)) {
    BODY_HEADERS.forEach((name) => headers.delete(name))
    return { url: nextUrl, method: 'GET', body: undefined }
  }
  if (hasUnreplayableBody) {
    throw new TypeError(
      `Cannot follow ${status} redirect for a request whose body was already sent`
    )
  }
  return { url: nextUrl, method: currentMethod, body }
}

async function resolveScopedProxyCaConfig(
  rawCaPath: string | null | undefined
): Promise<ProxyTlsCaConfig | undefined> {
  const normalized = normalizeProxyCaPath(rawCaPath)
  if (!normalized.ok || !normalized.value) {
    return undefined
  }
  const { bundle, error } = await loadProxyCaBundle(normalized.value)
  if (!bundle) {
    if (error) {
      console.warn(`[proxy] ${error}`)
    }
    return undefined
  }
  return { cacheKey: bundle.cacheKey, pemBlocks: bundle.pemBlocks }
}

/** Headless Node fetch that honors HTTPS_PROXY / HTTP_PROXY / ALL_PROXY / NO_PROXY. */
export async function fetchWithNodeEnvProxy(
  input: string | URL,
  init?: RequestInit,
  env: Record<string, string | undefined> = process.env,
  options?: { proxyCaPath?: string | null }
): Promise<Response> {
  if (!hasEnvProxy(env)) {
    return globalThis.fetch(input, init)
  }
  const scopedProxyCaPath =
    options?.proxyCaPath !== undefined
      ? options.proxyCaPath
      : env !== process.env
        ? env.NODE_EXTRA_CA_CERTS
        : undefined
  let cachedProxyCa: Promise<ProxyTlsCaConfig | undefined> | null = null
  const getScopedProxyCa = (): Promise<ProxyTlsCaConfig | undefined> =>
    (cachedProxyCa ??= resolveScopedProxyCaConfig(scopedProxyCaPath))
  const initialResolved = resolveHttpProxy(input, env)
  const redirectMode = init?.redirect ?? 'follow'
  if (!initialResolved && redirectMode !== 'follow') {
    return globalThis.fetch(input, init)
  }
  const signal = init?.signal ?? undefined
  if (signal?.aborted) {
    throw abortReason(signal)
  }

  let currentUrl: URL
  let currentMethod: string
  let headers: Headers
  let body: Uint8Array<ArrayBuffer> | undefined
  let resolved: { proxyUrl: URL; targetUrl: URL } | null
  let redirects = 0

  if (!initialResolved) {
    // Direct first hops (e.g. loopback / NO_PROXY) stay on native fetch unless they redirect.
    try {
      currentUrl = input instanceof URL ? input : new URL(input)
    } catch {
      return globalThis.fetch(input, init)
    }
    if (currentUrl.protocol !== 'http:' && currentUrl.protocol !== 'https:') {
      return globalThis.fetch(input, init)
    }
    const initialMethod = init?.method
    const initialHeaders = new Headers(init?.headers)
    const stableBody = snapshotMutableBody(init?.body)
    const direct = await globalThis.fetch(input, {
      ...init,
      method: initialMethod,
      headers: initialHeaders,
      body: stableBody,
      redirect: 'manual'
    })
    const location = direct.headers.get('location')
    if (!REDIRECT_STATUSES.has(direct.status) || !location) {
      return direct
    }
    await direct.body?.cancel().catch(() => undefined)
    currentMethod = (initialMethod ?? 'GET').toUpperCase()
    const isStreamBody = stableBody instanceof ReadableStream
    let replayableBody: Uint8Array<ArrayBuffer> | undefined
    if (!dropsRedirectBody(direct.status, currentMethod) && stableBody != null && !isStreamBody) {
      // Materialize via Request so FormData/Blob/URLSearchParams keep Fetch-synthesized Content-Type.
      const materialized = new Request(currentUrl, {
        method: initialMethod,
        headers: initialHeaders,
        body: stableBody
      })
      headers = new Headers(materialized.headers)
      replayableBody = await readRequestBody(materialized, signal)
    } else {
      headers = new Headers(initialHeaders)
    }
    ;({
      url: currentUrl,
      method: currentMethod,
      body
    } = advanceRedirect(
      currentUrl,
      currentMethod,
      headers,
      replayableBody,
      direct.status,
      location,
      isStreamBody
    ))
    resolved = resolveHttpProxy(currentUrl, env)
    redirects = 1
  } else {
    const request = init ? new Request(input, { ...init, signal: undefined }) : new Request(input)
    currentUrl = initialResolved.targetUrl
    currentMethod = request.method.toUpperCase()
    headers = new Headers(request.headers)
    body =
      currentMethod === 'GET' || currentMethod === 'HEAD' || request.body === null
        ? undefined
        : await readRequestBody(request, signal)
    resolved = initialResolved
  }

  for (; ; redirects += 1) {
    const response = resolved
      ? await sendProxiedHttpRequest(resolved.proxyUrl, resolved.targetUrl, {
          method: currentMethod,
          headers,
          body,
          signal,
          rejectRedirect: redirectMode === 'error',
          // Why: the CA read can hang on a stalled network share; abort must not wait for it.
          proxyCa: await waitForPromiseWithSignal(getScopedProxyCa(), signal)
        })
      : await globalThis.fetch(currentUrl, {
          method: currentMethod,
          headers,
          body,
          redirect: 'manual',
          signal
        })

    const location = response.headers.get('location')
    if (
      !REDIRECT_STATUSES.has(response.status) ||
      redirectMode === 'manual' ||
      (redirectMode !== 'error' && !location)
    ) {
      return stampResponseMeta(response, currentUrl, redirects > 0)
    }
    await response.body?.cancel().catch(() => undefined)
    if (redirectMode === 'error' || redirects >= MAX_REDIRECTS) {
      throw new TypeError(
        redirectMode === 'error'
          ? `Unexpected redirect (${response.status})`
          : `Too many redirects (>${MAX_REDIRECTS})`
      )
    }
    ;({
      url: currentUrl,
      method: currentMethod,
      body
    } = advanceRedirect(
      currentUrl,
      currentMethod,
      headers,
      body,
      response.status,
      location!,
      false
    ))
    resolved = resolveHttpProxy(currentUrl, env)
  }
}
