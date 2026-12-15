import { describe, expect, it } from 'vitest'
import {
  decodeBase64Bytes,
  decodeCanonicalBase64Bytes,
  encodeBase64Bytes
} from './base64-byte-codec'

describe('base64 byte codec', () => {
  it('encodes and decodes the standard padding lengths', () => {
    expect(encodeBase64Bytes(new Uint8Array())).toBe('')
    expect(encodeBase64Bytes(Uint8Array.of(0x61))).toBe('YQ==')
    expect(encodeBase64Bytes(Uint8Array.of(0x61, 0x62))).toBe('YWI=')
    expect(encodeBase64Bytes(Uint8Array.of(0x00, 0xff, 0x10))).toBe('AP8Q')
    expect(decodeBase64Bytes('YQ==')).toEqual(Uint8Array.of(0x61))
    expect(decodeCanonicalBase64Bytes('YQ==')).toEqual(Uint8Array.of(0x61))
    expect(decodeBase64Bytes('YWI=')).toEqual(Uint8Array.of(0x61, 0x62))
    expect(decodeCanonicalBase64Bytes('YWI=')).toEqual(Uint8Array.of(0x61, 0x62))
    expect(decodeBase64Bytes('AP8Q')).toEqual(Uint8Array.of(0x00, 0xff, 0x10))
    expect(decodeCanonicalBase64Bytes('AP8Q')).toEqual(Uint8Array.of(0x00, 0xff, 0x10))
    expect(decodeCanonicalBase64Bytes('')).toEqual(new Uint8Array())
  })

  it('rejects padding, whitespace, and alphabet that would not round-trip', () => {
    // YR== is the one-byte form of "a" with a stray low bit in the padded sextet.
    expect(decodeCanonicalBase64Bytes('YQ')).toBeNull()
    expect(decodeCanonicalBase64Bytes('YR==')).toBeNull()
    expect(decodeCanonicalBase64Bytes('YQ==\n')).toBeNull()
    expect(decodeCanonicalBase64Bytes('@@@@')).toBeNull()
  })

  it('joins a second chunk without inserting padding at 8190 bytes', () => {
    const bytes = new Uint8Array(8193)
    expect(encodeBase64Bytes(bytes)).toBe('A'.repeat(10924))
    expect(decodeCanonicalBase64Bytes('A'.repeat(10924))).toEqual(bytes)
  })
})
