import { lookup } from 'node:dns/promises'
import { fetchWithPinnedAddresses } from '../../host/pinned-address-fetch'
import { MAX_DISCOVERY_MANIFEST_BYTES } from '../../../shared/saelix-connect/discovery-manifest'
import { parseDiscoveryUrl, parseOrigin } from '../../../shared/saelix-connect/discovery-url'
import {
  FetchResponseBodyTooLargeError,
  readFetchResponseBytesWithinLimit
} from '../../../shared/network/fetch-response-body'
import type { MiotsuConnectionError } from '../../../shared/miotsu/miotsu-connection-error'
import type {
  MiotsuPendingConfirmation,
  MiotsuPinnedAddresses
} from '../../../shared/miotsu/miotsu-connection-types'
import { pinnedAddressesFor } from './miotsu-discovery-address-policy'
import {
  cancelMiotsuResponseBody,
  isJsonContentType,
  mapMiotsuTransportError,
  resolveMiotsuRedirect
} from './miotsu-discovery-response-policy'
import { miotsuTrustAnchors } from './miotsu-discovery-trust-store'

export const MAX_MIOTSU_MANIFEST_REDIRECTS = 3
export const MIOTSU_MANIFEST_CONNECT_TIMEOUT_MS = 5_000
export const MIOTSU_MANIFEST_REQUEST_TIMEOUT_MS = 10_000
const MANIFEST_PATH = '/.well-known/saelix-connect'

export type MiotsuDiscoveryTransport = {
  /** One resolution per host; the returned addresses are pinned for every request to that host. */
  resolve(hostname: string): Promise<readonly string[]>
  request(url: string, init: RequestInit, addresses: readonly string[]): Promise<Response>
}

export const systemMiotsuDiscoveryTransport: MiotsuDiscoveryTransport = {
  resolve: async (hostname) =>
    (await lookup(hostname, { all: true, verbatim: true })).map((answer) => answer.address),
  request: (url, init, addresses) => {
    const ca = miotsuTrustAnchors()
    return fetchWithPinnedAddresses(
      url,
      init,
      addresses.map((address) => ({ address })),
      ca === undefined ? {} : { ca }
    )
  }
}

export type FetchMiotsuManifestOptions = {
  baseUrl: string
  /** The user enabled HTTP for this literal loopback development instance. */
  allowLoopbackHttp?: boolean
  /** Origins the user explicitly confirmed for a cross-origin redirect. */
  confirmedRedirectOrigins?: readonly string[]
  transport?: MiotsuDiscoveryTransport
  requestTimeoutMs?: number
  /** Test seam for the one clock that spans every redirect hop. */
  nowMs?: () => number
}

export type MiotsuRedirectConfirmation = Extract<
  MiotsuPendingConfirmation,
  { kind: 'redirect_origin' }
>

export type MiotsuManifestFetchResult =
  | {
      ok: true
      text: string
      finalUrl: string
      manifestOrigin: string
      cacheControl: string | null
      redirects: readonly string[]
      pinnedAddresses: MiotsuPinnedAddresses
    }
  | { ok: false; confirmation: MiotsuRedirectConfirmation }
  | { ok: false; error: MiotsuConnectionError }

/**
 * Fetches the unauthenticated manifest with manual redirects, a pinned DNS answer, a bounded body
 * and a bounded time. No request carries a credential. REQ-006, REQ-046 and REQ-052.
 */
export async function fetchMiotsuManifest(
  options: FetchMiotsuManifestOptions
): Promise<MiotsuManifestFetchResult> {
  if (tlsValidationDisabled()) {
    return {
      ok: false,
      error: {
        code: 'tls_untrusted',
        message: 'certificate validation is disabled by NODE_TLS_REJECT_UNAUTHORIZED=0'
      }
    }
  }
  const allowLoopbackHttp = options.allowLoopbackHttp ?? false
  const parsedBase = parseDiscoveryUrl(options.baseUrl, {
    allowLoopbackHttp,
    allowQueryAndFragment: false
  })
  if (!parsedBase.ok) {
    return { ok: false, error: { code: 'invalid_base_url', message: parsedBase.reason } }
  }
  const base = parsedBase.url
  const firstOrigin = base.origin
  const confirmedOrigins = new Set(
    (options.confirmedRedirectOrigins ?? [])
      .map((origin) => parseOrigin(origin))
      .filter((origin): origin is string => origin !== null)
  )
  const transport = options.transport ?? systemMiotsuDiscoveryTransport
  const timeoutMs = options.requestTimeoutMs ?? MIOTSU_MANIFEST_REQUEST_TIMEOUT_MS
  const nowMs = options.nowMs ?? (() => performance.now())
  // One clock spans the whole redirect chain, not one budget per hop.
  const deadline = nowMs() + timeoutMs
  const pinnedByHost = new Map<string, readonly string[]>()
  const redirects: string[] = []
  let current = new URL(manifestUrl(base))
  let redirectCount = 0

  while (true) {
    const remainingMs = deadline - nowMs()
    if (remainingMs <= 0) {
      return {
        ok: false,
        error: {
          code: 'discovery_unreachable',
          message: `discovery exceeded ${timeoutMs}ms before completing`
        }
      }
    }
    const addresses = await pinnedAddressesFor({
      url: current,
      firstOrigin,
      confirmedOrigins,
      allowLoopbackHttp,
      resolve: (hostname) => transport.resolve(hostname),
      pinnedByHost
    })
    if (!addresses.ok) {
      return addresses
    }
    let response: Response
    const request = requestSignal(remainingMs)
    try {
      response = await transport.request(
        current.toString(),
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          redirect: 'manual',
          signal: request.signal
        },
        addresses.addresses
      )
    } catch (error) {
      request.connected()
      return { ok: false, error: mapMiotsuTransportError(error) }
    }
    request.connected()

    const status = response.status
    if (status >= 300 && status < 400) {
      const location = response.headers.get('location')
      await cancelMiotsuResponseBody(response)
      if (location === null) {
        return {
          ok: false,
          error: { code: 'manifest_redirect_invalid', message: 'redirect has no Location header' }
        }
      }
      if (redirectCount >= MAX_MIOTSU_MANIFEST_REDIRECTS) {
        return {
          ok: false,
          error: {
            code: 'manifest_redirect_limit',
            message: `discovery follows at most ${MAX_MIOTSU_MANIFEST_REDIRECTS} redirects`
          }
        }
      }
      const target = resolveMiotsuRedirect(current, location, allowLoopbackHttp)
      if (!target.ok) {
        return target
      }
      if (target.url.origin !== firstOrigin && !confirmedOrigins.has(target.url.origin)) {
        return {
          ok: false,
          confirmation: { kind: 'redirect_origin', origin: target.url.origin }
        }
      }
      redirectCount += 1
      redirects.push(target.url.toString())
      current = target.url
      continue
    }

    const statusFailure = rejectStatus(status)
    if (statusFailure !== null) {
      await cancelMiotsuResponseBody(response)
      return { ok: false, error: statusFailure }
    }
    if (!isJsonContentType(response.headers.get('content-type'))) {
      await cancelMiotsuResponseBody(response)
      return {
        ok: false,
        error: {
          code: 'manifest_not_json',
          message: 'the manifest response is not application/json with charset=utf-8'
        }
      }
    }
    return readManifestBody(response, current, redirects, pinnedByHost)
  }
}

async function readManifestBody(
  response: Response,
  current: URL,
  redirects: readonly string[],
  pinnedByHost: ReadonlyMap<string, readonly string[]>
): Promise<MiotsuManifestFetchResult> {
  let bytes: Uint8Array
  try {
    bytes = await readFetchResponseBytesWithinLimit(response, MAX_DISCOVERY_MANIFEST_BYTES)
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof FetchResponseBodyTooLargeError
          ? {
              code: 'manifest_too_large',
              message: `the manifest exceeds ${MAX_DISCOVERY_MANIFEST_BYTES} bytes`
            }
          : mapMiotsuTransportError(error)
    }
  }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return {
      ok: false,
      error: { code: 'manifest_malformed', message: 'the manifest is not valid UTF-8' }
    }
  }
  return {
    ok: true,
    text,
    finalUrl: current.toString(),
    manifestOrigin: current.origin,
    cacheControl: response.headers.get('cache-control'),
    redirects,
    pinnedAddresses: Object.fromEntries(pinnedByHost)
  }
}

function rejectStatus(status: number): MiotsuConnectionError | null {
  if (status === 404 || status === 410) {
    return {
      code: 'not_a_saelix_connect_instance',
      message: 'the URL does not serve a Saelix Connect manifest',
      status
    }
  }
  if (status >= 500) {
    return {
      code: 'discovery_unavailable',
      message: 'the instance is temporarily unavailable',
      status
    }
  }
  if (status !== 200) {
    return { code: 'manifest_http_status', message: `unexpected HTTP status ${status}`, status }
  }
  return null
}

function manifestUrl(base: URL): string {
  const basePath = base.pathname === '/' ? '' : base.pathname.replace(/\/$/, '')
  return `${base.origin}${basePath}${MANIFEST_PATH}`
}

/** Connect has its own 5 second cap inside the chain's remaining total budget. */
function requestSignal(remainingMs: number): { signal: AbortSignal; connected: () => void } {
  const connect = new AbortController()
  const timer = setTimeout(
    () => connect.abort(new Error('connect timeout')),
    Math.min(MIOTSU_MANIFEST_CONNECT_TIMEOUT_MS, remainingMs)
  )
  timer.unref()
  return {
    signal: AbortSignal.any([connect.signal, AbortSignal.timeout(remainingMs)]),
    connected: () => clearTimeout(timer)
  }
}

function tlsValidationDisabled(): boolean {
  return process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0'
}
