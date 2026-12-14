import http from 'node:http'
import https from 'node:https'
import type { LookupFunction } from 'node:net'
import { mainSessionFetch } from '../network/main-session-fetch'
import { guardedLookup, linkPreviewTarget } from './link-preview-address-guard'
import { linkPreviewRoute, type LinkPreviewRoute } from './link-preview-route'

const MAX_REDIRECTS = 4
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const USER_AGENT =
  'Mozilla/5.0 (compatible; OrcaLinkPreview/1.0; +https://github.com/stablyai/orca)'

export type LinkPreviewResource = {
  /** The URL that answered, after redirects. */
  url: URL
  mimeType: string
  contentType: string
  body: Buffer
}

export type LinkPreviewResourceRequest = {
  /** A page keeps what it read up to the cap or `</head>`; an image over the cap is dropped. */
  kind: 'page' | 'image'
  mimeTypes: ReadonlySet<string>
  maxBytes: number
  signal: AbortSignal
  lookup?: LookupFunction
  /** Picks each hop's route; the app's proxy policy by default. */
  route?: (url: URL, signal: AbortSignal) => Promise<LinkPreviewRoute>
  /** Sends a proxied hop; the app's HTTP client (no cookies, manual redirects) by default. */
  proxyFetch?: (url: string, init: RequestInit) => Promise<Response>
}

type Hop =
  | { kind: 'redirect'; location: string }
  | { kind: 'resource'; resource: LinkPreviewResource }

type ResponseHead = {
  status: number
  contentType: string
  contentLength: string | undefined
  location: string | undefined
}

/** `add` answers `undefined` to keep reading; anything else settles the hop. */
type BodyReader = {
  add(chunk: Buffer): Hop | null | undefined
  end(): Hop
}

/**
 * GET without cookies, re-checking every redirect hop. A hop the proxy policy sends direct connects
 * from here through the address guard; a proxied hop leaves through the proxy, which resolves the
 * name on its side, so only the host-name check applies to it.
 */
export async function fetchLinkPreviewResource(
  target: string,
  request: LinkPreviewResourceRequest
): Promise<LinkPreviewResource | null> {
  const routeFor = request.route ?? linkPreviewRoute
  let url = linkPreviewTarget(target)
  for (let redirects = 0; url; redirects++) {
    const route = await routeFor(url, request.signal)
    if (route === 'none') {
      return null
    }
    const hop =
      route === 'direct' ? await requestDirect(url, request) : await requestProxied(url, request)
    if (hop?.kind !== 'redirect') {
      return hop?.resource ?? null
    }
    url = redirects < MAX_REDIRECTS ? linkPreviewTarget(hop.location, url) : null
  }
  return null
}

function requestHeaders(request: LinkPreviewResourceRequest): Record<string, string> {
  return {
    accept: request.kind === 'page' ? 'text/html' : 'image/*',
    'user-agent': USER_AGENT
  }
}

/** A redirect or a refusal settles the hop from its head; otherwise its body is to be read. */
function readHead(
  url: URL,
  head: ResponseHead,
  request: LinkPreviewResourceRequest
): Hop | null | BodyReader {
  const { status, location } = head
  if (REDIRECT_STATUSES.has(status) || status < 200 || status >= 300) {
    return REDIRECT_STATUSES.has(status) && location ? { kind: 'redirect', location } : null
  }
  const mimeType = head.contentType.split(';')[0].trim().toLowerCase()
  if (
    !request.mimeTypes.has(mimeType) ||
    (request.kind === 'image' && Number(head.contentLength) > request.maxBytes)
  ) {
    return null
  }
  return bodyReader(url, mimeType, head.contentType, request)
}

function bodyReader(
  url: URL,
  mimeType: string,
  contentType: string,
  request: LinkPreviewResourceRequest
): BodyReader {
  const chunks: Buffer[] = []
  let size = 0
  let headTail = ''
  const end = (): Hop => ({
    kind: 'resource',
    resource: { url, mimeType, contentType, body: Buffer.concat(chunks) }
  })
  return {
    end,
    add(chunk) {
      size += chunk.length
      if (size > request.maxBytes) {
        if (request.kind === 'image') {
          return null
        }
        chunks.push(chunk.subarray(0, chunk.length - (size - request.maxBytes)))
        return end()
      }
      chunks.push(chunk)
      if (request.kind === 'page') {
        // Only the new chunk plus a short carry is searched, so the scan stays linear.
        const window = headTail + chunk.toString('latin1')
        if (/<\/head\s*>/i.test(window)) {
          return end()
        }
        headTail = window.slice(-8)
      }
      return undefined
    }
  }
}

const isBodyReader = (outcome: Hop | null | BodyReader): outcome is BodyReader =>
  outcome !== null && 'add' in outcome

/** Connects from here, so the guard sees and checks every address the name resolves to. */
function requestDirect(url: URL, request: LinkPreviewResourceRequest): Promise<Hop | null> {
  return new Promise((resolve) => {
    let settled = false
    const settle = (hop: Hop | null): void => {
      if (!settled) {
        settled = true
        resolve(hop)
      }
    }
    const client = url.protocol === 'https:' ? https : http
    const outgoing = client.get(
      url,
      {
        agent: false,
        lookup: request.lookup ?? guardedLookup,
        signal: request.signal,
        headers: requestHeaders(request)
      },
      (response) => {
        const outcome = readHead(
          url,
          {
            status: response.statusCode ?? 0,
            contentType: response.headers['content-type'] ?? '',
            contentLength: response.headers['content-length'],
            location: response.headers.location
          },
          request
        )
        if (!isBodyReader(outcome)) {
          response.destroy()
          settle(outcome)
          return
        }
        const finish = (hop: Hop | null): void => {
          response.destroy()
          settle(hop)
        }
        response.on('data', (chunk: Buffer) => {
          if (settled) {
            return
          }
          const hop = outcome.add(chunk)
          if (hop !== undefined) {
            finish(hop)
          }
        })
        response.on('end', () => finish(outcome.end()))
        response.on('error', () => settle(null))
        response.on('close', () => settle(null))
      }
    )
    outgoing.on('error', () => settle(null))
  })
}

/** Leaves through the app's HTTP client, so the proxy setting, the OS proxy and PAC apply. */
async function requestProxied(url: URL, request: LinkPreviewResourceRequest): Promise<Hop | null> {
  const send = request.proxyFetch ?? mainSessionFetch
  let response: Response
  try {
    response = await send(url.href, {
      redirect: 'manual',
      signal: request.signal,
      headers: requestHeaders(request)
    })
  } catch {
    return null
  }
  const outcome = readHead(
    url,
    {
      status: response.status,
      contentType: response.headers.get('content-type') ?? '',
      contentLength: response.headers.get('content-length') ?? undefined,
      location: response.headers.get('location') ?? undefined
    },
    request
  )
  const reader = isBodyReader(outcome) ? response.body?.getReader() : undefined
  if (!isBodyReader(outcome) || !reader) {
    // Callers must consume or cancel response bodies.
    await response.body?.cancel().catch(() => undefined)
    return isBodyReader(outcome) ? outcome.end() : outcome
  }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        return outcome.end()
      }
      const hop = outcome.add(Buffer.from(value))
      if (hop !== undefined) {
        await reader.cancel().catch(() => undefined)
        return hop
      }
    }
  } catch {
    await reader.cancel().catch(() => undefined)
    return null
  }
}
