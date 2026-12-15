import { describe, expect, it } from 'vitest'
import { base64ByteLength, downloadImageAttachment } from './images'
import { MAX_IMAGE_BYTES } from './meta'

// A 2,097,152-byte payload encodes to ceil(n/3)*4 chars with 1 '=' padding:
// 2,097,152 = 3*699,050 + 2 → base64 length = 2,796,200, overcounting by 1 byte.
const AT_LIMIT_BYTES = MAX_IMAGE_BYTES
const AT_LIMIT_B64_LEN = Math.ceil(AT_LIMIT_BYTES / 3) * 4
const OVER_LIMIT_B64_LEN = AT_LIMIT_B64_LEN + 4

describe('cached attachment image byte-size accounting at the 2 MiB boundary', () => {
  it('accounts the exact byte size for padding-terminated base64 at the limit', () => {
    const b64 = `${'a'.repeat(AT_LIMIT_B64_LEN - 1)}=`
    expect(base64ByteLength(b64)).toBe(AT_LIMIT_BYTES)
    // The old Math.floor(len*3/4) formula counted 2,097,153 and silently dropped the image.
    expect(Math.floor((b64.length * 3) / 4)).toBe(AT_LIMIT_BYTES + 1)
  })

  it('still rejects payloads whose decoded size exceeds the limit', () => {
    const b64 = `${'a'.repeat(OVER_LIMIT_B64_LEN)}`
    expect(base64ByteLength(b64)).toBe(AT_LIMIT_BYTES + 4)
    expect(base64ByteLength(b64)).toBeGreaterThan(MAX_IMAGE_BYTES)
  })

  it('uses Buffer.byteLength semantics matching downloadImageAttachment accounting', () => {
    const bytes = Buffer.alloc(AT_LIMIT_BYTES, 0x61)
    const b64 = bytes.toString('base64')
    expect(base64ByteLength(b64)).toBe(AT_LIMIT_BYTES)
  })

  it('keeps downloadImageAttachment exported for the reader pipeline', () => {
    expect(typeof downloadImageAttachment).toBe('function')
  })
})
