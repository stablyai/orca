import { getMainHttpClient } from '../../network/http-client'

const CERT_ERROR_CODES = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'CERT_SIGNATURE_FAILURE',
  'ERR_TLS_CERT_ALTNAME_INVALID'
])

const DNS_ERROR_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_NONAME',
  'net::ERR_NAME_NOT_RESOLVED',
  'net::ERR_DNS_TIMED_OUT'
])

const TIMEOUT_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'TimeoutError',
  'net::ERR_TIMED_OUT',
  'net::ERR_CONNECTION_TIMED_OUT'
])

const REDIRECT_ERROR_CODES = new Set(['net::ERR_TOO_MANY_REDIRECTS', 'net::ERR_UNSAFE_REDIRECT'])

const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'UND_ERR_SOCKET',
  'net::ERR_INTERNET_DISCONNECTED',
  'net::ERR_ADDRESS_UNREACHABLE',
  'net::ERR_NETWORK_CHANGED',
  'net::ERR_BLOCKED_BY_CLIENT'
])

const CHROMIUM_NET_ERROR = /\bnet::ERR_[A-Z0-9_]+\b/
const GENERIC_FETCH_MESSAGE = /^(?:fetch failed|failed to fetch)$/i

type NetworkErrorKind = 'cert' | 'dns' | 'timeout' | 'redirect' | 'connection' | 'other'

type ClassifiedNetworkError = {
  kind: NetworkErrorKind
  code: string | null
  detail: string | null
}

function classifyErrorCode(code: string): NetworkErrorKind {
  if (
    CERT_ERROR_CODES.has(code) ||
    code.startsWith('CERT_') ||
    code.startsWith('ERR_TLS_CERT_') ||
    code.startsWith('net::ERR_CERT_')
  ) {
    return 'cert'
  }
  if (DNS_ERROR_CODES.has(code)) {
    return 'dns'
  }
  if (TIMEOUT_ERROR_CODES.has(code)) {
    return 'timeout'
  }
  if (REDIRECT_ERROR_CODES.has(code)) {
    return 'redirect'
  }
  if (
    CONNECTION_ERROR_CODES.has(code) ||
    code.startsWith('net::ERR_PROXY_') ||
    code.startsWith('net::ERR_TUNNEL_') ||
    code.startsWith('net::ERR_CONNECTION_') ||
    code.startsWith('net::ERR_SSL_')
  ) {
    return 'connection'
  }
  return 'other'
}

function readStringField(value: unknown, field: 'code' | 'name' | 'message'): string | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  let candidate: unknown
  if (field === 'code' && 'code' in value) {
    candidate = value.code
  } else if (field === 'name' && 'name' in value) {
    candidate = value.name
  } else if (field === 'message' && 'message' in value) {
    candidate = value.message
  }
  if (typeof candidate !== 'string') {
    return null
  }
  const trimmed = candidate.trim()
  return trimmed || null
}

function collectErrorLinks(error: unknown): unknown[] {
  const links: unknown[] = []
  const queue: unknown[] = [error]
  const seen = new Set<unknown>()
  while (queue.length > 0 && links.length < 12) {
    const current = queue.shift()
    if (current === undefined || current === null || seen.has(current)) {
      continue
    }
    seen.add(current)
    links.push(current)
    if (typeof current === 'object') {
      if ('cause' in current && current.cause !== undefined) {
        queue.push(current.cause)
      }
      if ('errors' in current && Array.isArray(current.errors)) {
        queue.push(...current.errors)
      }
    }
  }
  return links
}

function extractErrorCode(link: unknown): string | null {
  const code = readStringField(link, 'code')
  if (code) {
    return code
  }
  const message = readStringField(link, 'message')
  if (message) {
    const chromium = CHROMIUM_NET_ERROR.exec(message)
    if (chromium) {
      return chromium[0]
    }
  }
  if (readStringField(link, 'name') === 'TimeoutError') {
    return 'TimeoutError'
  }
  return null
}

function classifyNetworkError(error: unknown): ClassifiedNetworkError {
  let fallbackCode: string | null = null
  let sawRedirect = false
  let detail: string | null = null

  for (const link of collectErrorLinks(error)) {
    const code = extractErrorCode(link)
    if (code) {
      const kind = classifyErrorCode(code)
      if (kind !== 'other') {
        return { kind, code, detail }
      }
      fallbackCode ??= code
    }
    const message = readStringField(link, 'message')
    if (message) {
      if (/unexpected redirect/i.test(message)) {
        sawRedirect = true
      }
      if (!detail && !GENERIC_FETCH_MESSAGE.test(message)) {
        detail = message
      }
    }
  }

  if (sawRedirect) {
    return { kind: 'redirect', code: fallbackCode, detail }
  }
  return { kind: 'other', code: fallbackCode, detail }
}

function hostFromUrl(url: string): string {
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

function pickBestClassification(
  primary: ClassifiedNetworkError,
  fallback: ClassifiedNetworkError
): ClassifiedNetworkError {
  if (primary.kind !== 'other') {
    return primary
  }
  if (fallback.kind !== 'other') {
    return fallback
  }
  if (primary.code) {
    return primary
  }
  if (fallback.code) {
    return fallback
  }
  return primary.detail ? primary : fallback
}

export function formatCloudNetworkError(
  url: string,
  primaryError: unknown,
  fallbackError: unknown
): Error {
  const host = hostFromUrl(url)
  const picked = pickBestClassification(
    classifyNetworkError(primaryError),
    classifyNetworkError(fallbackError)
  )
  const codeSuffix = picked.code ? ` (${picked.code})` : ''
  const suffix = codeSuffix || (picked.detail ? ` (${picked.detail})` : '')

  let message: string
  switch (picked.kind) {
    case 'cert':
      message = `Could not verify the security certificate for ${host}${suffix}. Check VPN, corporate proxy or HTTPS-filtering software.`
      break
    case 'dns':
      message = `Could not resolve ${host}${suffix}. Check your DNS or internet connection.`
      break
    case 'timeout':
      message = `Timed out connecting to ${host}${suffix}. Check your network or proxy settings.`
      break
    case 'redirect':
      message = `Request to ${host} was redirected unexpectedly${codeSuffix}. Check for a captive portal or intercepting proxy.`
      break
    case 'connection':
      message = `Could not reach ${host}${suffix}. Check your proxy, VPN or firewall settings.`
      break
    case 'other':
      message = `Could not reach ${host}${suffix}. Check your network, VPN or proxy settings.`
      break
  }

  return new Error(message, { cause: fallbackError })
}

/**
 * Use Chromium's network stack (OS certificates and proxy) first, then retry once with Node's
 * fetch on a network-level throw so anyone who can sign in today keeps working.
 */
export async function fetchCloudPost(url: string, buildInit: () => RequestInit): Promise<Response> {
  try {
    return await getMainHttpClient().fetch(url, {
      ...buildInit(),
      credentials: 'omit',
      cache: 'no-store'
    })
  } catch (primaryError) {
    try {
      return await globalThis.fetch(url, buildInit())
    } catch (fallbackError) {
      throw formatCloudNetworkError(url, primaryError, fallbackError)
    }
  }
}
