import http from 'node:http'
import https from 'node:https'
import { addAbortSignal } from 'node:stream'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { getMainHttpClient } from '../network/http-client'
import { mainSessionFetch } from '../network/main-session-fetch'
import { wrapDecodedStream } from '../network/node-env-proxy-request'
import { onProxySessionReadinessChanged } from '../network/proxy-session-readiness-listeners'
import {
  isProxySessionApplicationReady,
  proxySessionPolicyGeneration
} from '../network/proxy-settings'
import { readPageMetadata } from '../network/page-metadata/page-metadata-client'
import type { LinkPreviewPageMetadata } from './link-preview-page-metadata'
import { createHeadCutoff } from './link-preview-head-cutoff'
import { guardedLookup, linkPreviewTarget } from './link-preview-address-guard'
import {
  isBodyReader,
  readHead,
  type Hop,
  type LinkPreviewResource,
  type LinkPreviewResourceRequest
} from './link-preview-body-reader'
import { linkPreviewRoute, type LinkPreviewRoute } from './link-preview-route'

export type { LinkPreviewResource, LinkPreviewResourceRequest }

const MAX_REDIRECTS = 4
const USER_AGENT =
  'Mozilla/5.0 (compatible; OrcaLinkPreview/1.0; +https://github.com/stablyai/orca)'

export type LinkPreviewResource = {
  /** The URL that answered, after redirects. */
  url: URL
  mimeType: string
  contentType: string
  body: Buffer
  metadata?: LinkPreviewPageMetadata | null
}

export type LinkPreviewResourceRequest = {
  /** A page keeps what it read up to the cap or `</head>`; an image over the cap is dropped. */
  kind: 'page' | 'image'
  mimeTypes: ReadonlySet<string>
  maxBytes: number
  signal: AbortSignal
  lookup?: LookupFunction
  /** Refuse every cleartext hop, redirects included. */
  httpsOnly?: boolean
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

type BodyReader = {
  add(chunk: Buffer): Promise<Hop | null | undefined>
  end(): Hop
  timeout(): Promise<Hop | null>
}

/** GET without cookies, re-checking every redirect hop; direct hops pin through `guardedLookup` while proxied hops follow the app's proxy policy. */
export async function fetchLinkPreviewResource(
  target: string,
  request: LinkPreviewResourceRequest
): Promise<LinkPreviewResource | null> {
  let url = linkPreviewTarget(target)
  for (let redirects = 0; url && !request.signal.aborted; redirects++) {
    if (request.httpsOnly && url.protocol !== 'https:') {
      return null
    }
    const route = await linkPreviewRoute(url, request.signal)
    if (route.kind === 'none') {
      return null
    }
    const hop =
      route.kind === 'direct'
        ? await requestDirect(url, request)
        : await requestProxied(url, request, route)
    if (hop?.kind !== 'redirect') {
      const page = hop?.resource
      if (page && request.kind === 'page' && page.metadata === undefined) {
        const link = { url: page.url.href, contentType: page.contentType }
        page.metadata = await readPageMetadata(page.body, link)
      }
      return page ?? null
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
  const checkHead = request.kind === 'page' ? createHeadCutoff(request.maxBytes) : undefined
  let deferred = false
  const end = (): Extract<Hop, { kind: 'resource' }> => ({
    kind: 'resource',
    resource: { url, mimeType, contentType, body: Buffer.concat(chunks) }
  })
  const confirmHead = async (): Promise<Hop | undefined> => {
    const hop = end()
    // The prefix arrived in time. The worker has its own deadline, including queueing.
    const metadata = await readPageMetadata(hop.resource.body, { url: url.href, contentType })
    if (metadata && !metadata.headClosed) {
      return undefined
    }
    hop.resource.metadata = metadata
    return hop
  }
  return {
    end,
    async timeout() {
      return deferred && request.signal.aborted ? ((await confirmHead()) ?? null) : null
    },
    async add(chunk) {
      size += chunk.length
      if (size > request.maxBytes) {
        if (request.kind === 'image') {
          return null
        }
        chunks.push(chunk.subarray(0, chunk.length - (size - request.maxBytes)))
        return end()
      }
      chunks.push(chunk)
      // Buffered chunks can outlive the network deadline. Parse only their final body.
      const hint = !request.signal.aborted && checkHead?.(chunk, size)
      if (hint === 'deferred') {
        deferred = true
      }
      return hint === true ? confirmHead() : undefined
    }
  }
}

const isBodyReader = (outcome: Hop | null | BodyReader): outcome is BodyReader =>
  outcome !== null && 'add' in outcome

function requestDirect(url: URL, request: LinkPreviewResourceRequest): Promise<Hop | null> {
  return new Promise((resolve) => {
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
        const rawEncoding = response.headers['content-encoding']
        const encoding = (Array.isArray(rawEncoding) ? rawEncoding.join(',') : rawEncoding)
          ?.trim()
          .toLowerCase()
        const hasNonIdentityEncoding = Boolean(encoding && encoding !== 'identity')
        const outcome = readHead(
          url,
          {
            status: response.statusCode ?? 0,
            contentType: response.headers['content-type'] ?? '',
            contentLength: hasNonIdentityEncoding ? undefined : response.headers['content-length'],
            location: response.headers.location
          },
          request
        )
        if (!isBodyReader(outcome)) {
          response.destroy()
          resolve(outcome)
          return
        }
        const read = async (): Promise<Hop | null> => {
          for await (const chunk of response) {
            const hop = await outcome.add(chunk)
            if (hop !== undefined) {
              return hop
            }
          }
          return outcome.end()
        }
        // The response now owns completion, including any head already sent to the worker.
        resolve(read().catch(outcome.timeout))
      }
    )
    outgoing.on('error', () => resolve(null))
  })
}

async function requestProxied(
  url: URL,
  request: LinkPreviewResourceRequest,
  route: Extract<LinkPreviewRoute, { kind: 'proxy' }>
): Promise<Hop | null> {
  const init: RequestInit = {
    redirect: 'manual',
    credentials: 'omit',
    cache: 'no-store',
    signal: request.signal,
    headers: requestHeaders(request)
  }
  let response: Response | null = null
  if (route.proxies) {
    const fetchThroughProxy = getMainHttpClient().fetchThroughProxy
    if (!fetchThroughProxy) {
      return null
    }
    for (const httpProxyUrl of route.proxies) {
      if (request.signal.aborted) {
        return null
      }
      try {
        // Bound `fetchThroughProxy`'s internal `applyProxySettingsToSession` wait by the preview deadline.
        const pending = fetchThroughProxy(
          { httpProxyUrl, httpProxyBypassRules: '' },
          url.href,
          init
        )
        void pending.then(
          (res) => {
            if (request.signal.aborted) {
              void res.body?.cancel().catch(() => undefined)
            }
          },
          () => undefined
        )
        response = await waitForPromiseWithSignal(pending, request.signal)
        break
      } catch {
        continue
      }
    }
    if (!response) {
      return route.directFallback && !request.signal.aborted ? requestDirect(url, request) : null
    }
  } else {
    const guard = route.sessionGuard
    let dispatchSignal = request.signal
    let stopPolicyWatch: (() => void) | undefined
    if (guard) {
      const policyDrifted = (): boolean =>
        proxySessionPolicyGeneration(guard.session) !== guard.generation ||
        !isProxySessionApplicationReady(guard.session)
      if (policyDrifted()) {
        return null
      }
      // Cancel before Chromium dispatches if the session's policy changes (e.g. PROXY -> DIRECT).
      const policyAbort = new AbortController()
      stopPolicyWatch = onProxySessionReadinessChanged((changed) => {
        if (changed === guard.session && policyDrifted()) {
          policyAbort.abort()
        }
      })
      dispatchSignal = AbortSignal.any([request.signal, policyAbort.signal])
    }
    try {
      response = await mainSessionFetch(url.href, { ...init, signal: dispatchSignal })
    } catch {
      return null
    } finally {
      stopPolicyWatch?.()
    }
    if (dispatchSignal.aborted) {
      await response.body?.cancel().catch(() => undefined)
      return null
    }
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
    await response.body?.cancel().catch(() => undefined)
    return isBodyReader(outcome) ? outcome.end() : outcome
  }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        return outcome.end()
      }
      const hop = await outcome.add(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
      if (hop !== undefined) {
        await reader.cancel().catch(() => undefined)
        return hop
      }
    }
  } catch {
    await reader.cancel().catch(() => undefined)
    return outcome.timeout()
  }
}
