import type { FeishuQrErrorCode } from '../../shared/bots/feishu-local'

const TLS_TRUST_MARKERS = [
  'self signed certificate in certificate chain',
  'unable to get local issuer certificate',
  'unable to verify the first certificate'
] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readField(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined
}

function errorCodeOf(error: unknown): string {
  const code = readField(error, 'code')
  if (typeof code === 'string') {
    return code
  }
  return error instanceof Error && error.name === 'AbortError' ? 'abort' : ''
}

function errorDescriptionOf(error: unknown): string {
  const description = readField(error, 'description')
  if (typeof description === 'string' && description.trim()) {
    return description.trim()
  }
  if (error instanceof Error && error.message) {
    return error.message
  }
  return ''
}

function isTlsTrustFailure(error: unknown): boolean {
  if (errorCodeOf(error) === 'SELF_SIGNED_CERT_IN_CHAIN') {
    return true
  }
  const description = errorDescriptionOf(error).toLowerCase()
  return TLS_TRUST_MARKERS.some((marker) => description.includes(marker))
}

/** UI gets a code, never the raw SDK description. */
export function feishuQrErrorCode(error: unknown): FeishuQrErrorCode {
  const code = errorCodeOf(error)
  if (code === 'access_denied') {
    return 'denied'
  }
  if (code === 'expired_token') {
    return 'expired'
  }
  if (code === 'abort') {
    return 'cancelled'
  }
  if (isTlsTrustFailure(error)) {
    return 'tls'
  }
  return 'unknown'
}
