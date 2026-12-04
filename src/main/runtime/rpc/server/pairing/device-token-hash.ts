import { createHash, timingSafeEqual } from 'node:crypto'
import type { DeviceEntry } from './device-entry'

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/

export function hashPairingToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function isPairingTokenHash(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_PATTERN.test(value)
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, 'utf8')
  const rightBuf = Buffer.from(right, 'utf8')
  return leftBuf.length === rightBuf.length && timingSafeEqual(leftBuf, rightBuf)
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
  if (!candidate) {
    return false
  }
  if (device.tokenHash !== undefined) {
    return constantTimeEqual(device.tokenHash, hashPairingToken(candidate))
  }
  return device.token !== undefined && constantTimeEqual(device.token, candidate)
}

export function matchesExchangeToken(device: DeviceEntry, candidate: string): boolean {
  if (!candidate) {
    return false
  }
  if (device.exchangeTokenHash !== undefined) {
    return constantTimeEqual(device.exchangeTokenHash, hashPairingToken(candidate))
  }
  return device.exchangeToken !== undefined && constantTimeEqual(device.exchangeToken, candidate)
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
