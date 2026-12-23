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
          settle(outcome)
          return
        }
        const { stream: bodyStream, decoded } = wrapDecodedStream(response, encoding)
        if (!decoded && hasNonIdentityEncoding) {
          response.destroy()
          settle(null)
          return
        }
        if (bodyStream !== response) {
          addAbortSignal(request.signal, bodyStream)
        }
        const finish = (hop: Hop | null): void => {
          bodyStream.destroy()
          response.destroy()
          settle(hop)
        }
        bodyStream.on('data', (chunk: Buffer) => {
          if (settled) {
            return
          }
          const hop = outcome.add(chunk)
          if (hop !== undefined) {
            finish(hop)
          }
        })
        bodyStream.on('end', () => finish(outcome.end()))
        bodyStream.on('error', () => finish(null))
        bodyStream.on('close', () => settle(null))
      }
    )
    outgoing.on('error', () => settle(null))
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
      const hop = outcome.add(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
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
