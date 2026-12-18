import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { formatDeviceKeyFingerprint } from './device-key-fingerprint'

describe('formatDeviceKeyFingerprint', () => {
  it('formats a 32-byte base64 key as 4x4 uppercase hex SHA-256 matching mobile', () => {
    const key = Buffer.alloc(32, 0x42)
    const expectedHex = createHash('sha256').update(key).digest('hex').slice(0, 16).toUpperCase()
    const expected = `${expectedHex.slice(0, 4)} ${expectedHex.slice(4, 8)} ${expectedHex.slice(8, 12)} ${expectedHex.slice(12, 16)}`

    expect(formatDeviceKeyFingerprint(key.toString('base64'))).toBe(expected)
  })

  it('returns undefined for missing, wrong-length, or non-canonical base64 keys', () => {
    expect(formatDeviceKeyFingerprint(undefined)).toBeUndefined()
    expect(formatDeviceKeyFingerprint('')).toBeUndefined()
    expect(formatDeviceKeyFingerprint(Buffer.alloc(16, 1).toString('base64'))).toBeUndefined()
    expect(formatDeviceKeyFingerprint('not-valid-base64!!!')).toBeUndefined()
  })
})
