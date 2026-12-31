import { isRecord } from '#shared/validation/record'

const TRANSIENT_CONNECT_ERROR_CODES = new Set([
  'ENOENT',
  'EBUSY',
  'EPIPE',
  'ECONNREFUSED',
  'ECONNRESET'
])

export function isTransientConnectError(error: unknown): boolean {
  return (
    isRecord(error) &&
    typeof error.code === 'string' &&
    TRANSIENT_CONNECT_ERROR_CODES.has(error.code)
  )
}
