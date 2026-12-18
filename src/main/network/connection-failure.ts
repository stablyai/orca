import { chromiumNetError } from './chromium-net-error'

const TLS_TRUST_ERROR_CODES = new Set([
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_UNTRUSTED',
  'CERT_SIGNATURE_FAILURE',
  'ERR_TLS_CERT_ALTNAME_INVALID'
])
const TIMEOUT_ERROR_CODES = new Set(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'])
const CHROMIUM_TIMEOUT_ERRORS = new Set(['net::ERR_CONNECTION_TIMED_OUT', 'net::ERR_TIMED_OUT'])

function errorCode(error: unknown): string | null {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : null
}

// undici wraps the socket error as `TypeError('fetch failed', { cause })`.
function errorChain(error: unknown): unknown[] {
  const chain: unknown[] = []
  let current = error
  while (current !== undefined && current !== null && chain.length < 4) {
    chain.push(current)
    current = current instanceof Error ? current.cause : undefined
  }
  return chain
}

export function connectionFailure(error: unknown): {
  reason: 'tls_untrusted' | 'connect_timeout' | 'proxy_policy_unavailable'
  code: string
} | null {
  for (const link of errorChain(error)) {
    const code = errorCode(link)
    if (code && (TLS_TRUST_ERROR_CODES.has(code) || code.startsWith('CERT_'))) {
      return { reason: 'tls_untrusted', code }
    }
    if (code && TIMEOUT_ERROR_CODES.has(code)) {
      return { reason: 'connect_timeout', code }
    }
    const netError = chromiumNetError(link)
    if (netError?.startsWith('net::ERR_CERT_')) {
      return { reason: 'tls_untrusted', code: netError }
    }
    if (netError && CHROMIUM_TIMEOUT_ERRORS.has(netError)) {
      return { reason: 'connect_timeout', code: netError }
    }
    // The proxy guard cancels default-session requests while Topo's proxy policy failed to apply:
    // fail closed rather than reach the network some other way, and say so.
    if (netError === 'net::ERR_BLOCKED_BY_CLIENT') {
      return { reason: 'proxy_policy_unavailable', code: netError }
    }
  }
  return null
}
