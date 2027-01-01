import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { decryptWeComFile } from './wecom-crypto'

function encryptPadded32(plain: Buffer, key: Buffer): Buffer {
  const padLen = 32 - (plain.length % 32)
  const padded = Buffer.concat([plain, Buffer.alloc(padLen, padLen)])
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16))
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(padded), cipher.final()])
}

function defaultDecrypt(encrypted: Buffer, key: Buffer): Buffer {
  const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16))
  return Buffer.concat([decipher.update(encrypted), decipher.final()])
}

describe('decryptWeComFile', () => {
  const key = randomBytes(32)
  const keyBase64 = key.toString('base64')

  it('decrypts 32-byte PKCS#7 vectors that Node default unpadding rejects', () => {
    const nodeRejecting = [randomBytes(32), Buffer.alloc(40, 0x7b)] // pads of 32 and 24 (>16)
    for (const plain of nodeRejecting) {
      const encrypted = encryptPadded32(plain, key)
      expect(encrypted.length % 32).toBe(0)
      expect(() => defaultDecrypt(encrypted, key)).toThrow()
      expect(decryptWeComFile(encrypted, keyBase64).equals(plain)).toBe(true)
    }

    // Pad 16 (<17): Node strips it cleanly but must yield exact plaintext for us too.
    const exact16 = Buffer.from('0123456789abcdef')
    expect(decryptWeComFile(encryptPadded32(exact16, key), keyBase64).equals(exact16)).toBe(true)
    // Pad 2
    const plain30 = Buffer.alloc(30, 0x61)
    expect(decryptWeComFile(encryptPadded32(plain30, key), keyBase64).equals(plain30)).toBe(true)
  })

  it('rejects tampered padding and wrong keys', () => {
    const plain = Buffer.alloc(40, 0x41)
    const encrypted = encryptPadded32(plain, key)
    const lastBlockStart = encrypted.length - 16
    encrypted[lastBlockStart - 1] ^= 0x01
    expect(() => decryptWeComFile(encrypted, keyBase64)).toThrow(/padding/i)

    const otherKey = randomBytes(32).toString('base64')
    expect(() => decryptWeComFile(encryptPadded32(plain, key), otherKey)).toThrow()
  })

  it('rejects invalid key length and ciphertext size', () => {
    expect(() => decryptWeComFile(Buffer.alloc(32), Buffer.alloc(16).toString('base64'))).toThrow(
      /key length/i
    )
    expect(() => decryptWeComFile(Buffer.alloc(15), keyBase64)).toThrow(/length/i)
    expect(() => decryptWeComFile(Buffer.alloc(0), keyBase64)).toThrow(/length/i)
  })
})
