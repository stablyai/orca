// UUIDv7 command-id minter, MSP error codes, and typed error classes.

import { randomBytes } from 'node:crypto'

let lastUuidMs = 0
let lastUuidSeq = 0

/** RFC 9562 UUIDv7, monotonic within the same millisecond (required by MSP commandId). */
export function mintMspCommandId(nowMs = Date.now()): string {
  const bytes = randomBytes(16)
  let ms = nowMs
  if (ms <= lastUuidMs) {
    ms = lastUuidMs
    lastUuidSeq += 1
    if (lastUuidSeq > 0x0fff) {
      ms += 1
      lastUuidMs = ms
      lastUuidSeq = 0
    }
  } else {
    lastUuidMs = ms
    lastUuidSeq = ((bytes[6]! & 0x0f) << 8) | bytes[7]!
  }
  const hi = Math.floor(ms / 0x100000000)
  const lo = ms >>> 0
  bytes[0] = (hi >>> 8) & 0xff
  bytes[1] = hi & 0xff
  bytes[2] = (lo >>> 24) & 0xff
  bytes[3] = (lo >>> 16) & 0xff
  bytes[4] = (lo >>> 8) & 0xff
  bytes[5] = lo & 0xff
  bytes[6] = 0x70 | ((lastUuidSeq >>> 8) & 0x0f)
  bytes[7] = lastUuidSeq & 0xff
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export const MSP_ERROR_CODES = {
  capabilityRequired: -32010,
  notFound: -32011,
  commandRejected: -32030,
  skillNotFound: -32032,
  viewTruncated: -32040,
  boundaryPruned: -32042,
  approvalChoiceInvalid: -32052,
  approvalRequirementStale: -32053,
  userInputAnswerInvalid: -32057
} as const

export class MspRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown
  ) {
    super(message)
    this.name = 'MspRpcError'
  }
}

export class MspConnectionClosedError extends Error {
  constructor(message = 'Muse MSP connection closed') {
    super(message)
    this.name = 'MspConnectionClosedError'
  }
}

export class MspTimeoutError extends Error {
  constructor(
    readonly method: string,
    readonly timeoutMs: number
  ) {
    super(`Muse MSP request ${method} timed out after ${timeoutMs} ms`)
    this.name = 'MspTimeoutError'
  }
}

export function isMspRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function mspErrorDataRecord(error: unknown): Record<string, unknown> | null {
  if (!(error instanceof MspRpcError) || !isMspRecord(error.data)) {
    return null
  }
  return error.data
}

export function isMspAuthError(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : ''
  const data = mspErrorDataRecord(error)
  const kind = typeof data?.kind === 'string' ? data.kind.toLowerCase() : ''
  const reason = typeof data?.reason === 'string' ? data.reason.toLowerCase() : ''
  return (
    kind.includes('auth') ||
    kind.includes('unauthenticated') ||
    reason.includes('auth') ||
    reason.includes('login') ||
    message.includes('log in to muse') ||
    message.includes('not logged in') ||
    message.includes('unauthenticated') ||
    message.includes('authentication required')
  )
}
