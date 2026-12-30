import { createHash, timingSafeEqual } from 'node:crypto'
import type { DeviceEntry } from './device-entry'

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/
// Host-minted tokens are 48 hex chars and client exchange tokens are 48-128 hex chars.
export const MAX_PAIRING_TOKEN_LENGTH = 512

export function hashPairingToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function isPairingTokenHash(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_PATTERN.test(value)
}

function constantTimeEqualBuffer(stored: string, candidateBuf: Buffer): boolean {
  const storedBuf = Buffer.from(stored, 'utf8')
  return storedBuf.length === candidateBuf.length && timingSafeEqual(storedBuf, candidateBuf)
}

export type PairingTokenMatcher = {
  matchesDevice: (device: DeviceEntry) => boolean
  matchesExchange: (device: DeviceEntry) => boolean
}

/** Hashes and encodes `candidate` at most once across all rows checked in a lookup. */
export function createPairingTokenMatcher(candidate: string): PairingTokenMatcher {
  if (!candidate || candidate.length > MAX_PAIRING_TOKEN_LENGTH) {
    return { matchesDevice: () => false, matchesExchange: () => false }
  }
  let candidateHashBuf: Buffer | null = null
  let candidateRawBuf: Buffer | null = null
  const hashBuf = (): Buffer =>
    (candidateHashBuf ??= Buffer.from(hashPairingToken(candidate), 'utf8'))
  const rawBuf = (): Buffer => (candidateRawBuf ??= Buffer.from(candidate, 'utf8'))
  return {
    matchesDevice: (device) =>
      device.tokenHash !== undefined
        ? constantTimeEqualBuffer(device.tokenHash, hashBuf())
        : device.token !== undefined && constantTimeEqualBuffer(device.token, rawBuf()),
    matchesExchange: (device) =>
      device.exchangeTokenHash !== undefined
        ? constantTimeEqualBuffer(device.exchangeTokenHash, hashBuf())
        : device.exchangeToken !== undefined &&
          constantTimeEqualBuffer(device.exchangeToken, rawBuf())
  }
}

export function hasDeviceTokenCredential(device: DeviceEntry): boolean {
  return device.tokenHash !== undefined || device.token !== undefined
}

export function hasExchangeTokenCredential(device: DeviceEntry): boolean {
  return device.exchangeTokenHash !== undefined || device.exchangeToken !== undefined
}

export function deviceTokenHashOf(device: DeviceEntry): string | undefined {
  return (
    device.tokenHash ?? (device.token !== undefined ? hashPairingToken(device.token) : undefined)
  )
}

export function exchangeTokenHashOf(device: DeviceEntry): string | undefined {
  return (
    device.exchangeTokenHash ??
    (device.exchangeToken !== undefined ? hashPairingToken(device.exchangeToken) : undefined)
  )
}

export function matchesDeviceToken(device: DeviceEntry, candidate: string): boolean {
  return createPairingTokenMatcher(candidate).matchesDevice(device)
}

export function matchesExchangeToken(device: DeviceEntry, candidate: string): boolean {
  return createPairingTokenMatcher(candidate).matchesExchange(device)
}

export function hasPlaintextTokens(devices: readonly DeviceEntry[]): boolean {
  return devices.some((device) => device.token !== undefined || device.exchangeToken !== undefined)
}

/** Ensures no bearer token or exchange token is persisted in plaintext to orca-devices.json. */
export function stripPlaintextTokensForDisk(device: DeviceEntry): DeviceEntry {
  if (device.token === undefined && device.exchangeToken === undefined) {
    return device
  }
  const { token, exchangeToken, ...rest } = device
  const tokenHash = device.tokenHash ?? (token !== undefined ? hashPairingToken(token) : undefined)
  const exchangeTokenHash =
    device.exchangeTokenHash ??
    (exchangeToken !== undefined ? hashPairingToken(exchangeToken) : undefined)
  return {
    ...rest,
    ...(tokenHash !== undefined ? { tokenHash } : {}),
    ...(exchangeTokenHash !== undefined ? { exchangeTokenHash } : {})
  }
}
