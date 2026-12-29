import { expect, it } from 'vitest'
import { decodeSafariCookie } from './browser-cookie-safari-parser'

it('does not replace a truncated Safari cookie value with an empty value', () => {
  const record = Buffer.alloc(78)
  record.writeUInt32LE(78, 0)
  record.writeUInt32LE(48, 16)
  record.writeUInt32LE(61, 20)
  record.writeUInt32LE(69, 24)
  record.writeUInt32LE(71, 28)
  record.write('example.test\0session\0/\0secret\0', 48)
  expect(decodeSafariCookie(record)?.value).toBe('secret')
  expect(decodeSafariCookie(record.subarray(0, 77))).toBeNull()
  record[77] = 0x61
  expect(decodeSafariCookie(record)).toBeNull()
})

it('reads SameSite from the record flags CFNetwork writes', () => {
  // Flag words copied from records CFNetwork wrote for Secure cookies with each policy.
  const sameSiteFor = (flags: number) => {
    const record = Buffer.alloc(72)
    record.writeUInt32LE(72, 0)
    record.writeUInt32LE(flags, 8)
    record.writeUInt32LE(56, 16)
    record.writeUInt32LE(68, 20)
    record.writeUInt32LE(70, 24)
    record.writeUInt32LE(70, 28)
    record.write('.probe.test\0n\0/\0', 56)
    return decodeSafariCookie(record)?.sameSite
  }
  expect([0x4201, 0x4209, 0x4219, 0x4211, 0x420c].map(sameSiteFor)).toEqual([
    'no_restriction',
    'lax',
    'strict',
    'unspecified',
    'lax'
  ])
})
