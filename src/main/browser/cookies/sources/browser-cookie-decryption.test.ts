import { createCipheriv, createHash, pbkdf2Sync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { decryptChromiumCookieValue } from './browser-cookie-decryption'

const key = pbkdf2Sync('synthetic-password', 'saltysalt', 1003, 16, 'sha1')
const keyResult = { mode: 'aes-128-cbc' as const, keysByVersion: { v10: key } }
const host = '.example.com'

function encrypt(plaintext: Buffer): Buffer {
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '))
  return Buffer.concat([Buffer.from('v10'), cipher.update(plaintext), cipher.final()])
}

function withHostHash(hostKey: string, value: Buffer): Buffer {
  return Buffer.concat([createHash('sha256').update(hostKey).digest(), value])
}

describe('decryptChromiumCookieValue', () => {
  it('keeps pre-24 values whole even when they start with 32 non-ASCII bytes', () => {
    const value = 'ПриветМирПриветМир|user=42|theme=dark'
    expect(decryptChromiumCookieValue(encrypt(Buffer.from(value)), keyResult, host, 23)).toBe(value)
  })

  it('strips the schema-24 host hash and drops rows whose hash does not match', () => {
    const value = Buffer.from('ПриветМир|session=abc')
    expect(
      decryptChromiumCookieValue(encrypt(withHostHash(host, value)), keyResult, host, 24)
    ).toBe(value.toString())
    expect(
      decryptChromiumCookieValue(encrypt(withHostHash('.other.com', value)), keyResult, host, 24)
    ).toBeNull()
  })

  it('drops every row a wrong key decrypts to garbage instead of importing it', () => {
    const wrongKey = {
      mode: 'aes-128-cbc' as const,
      keysByVersion: { v10: pbkdf2Sync('other-password', 'saltysalt', 1003, 16, 'sha1') }
    }
    for (const schemaVersion of [23, 24]) {
      for (let index = 0; index < 3000; index += 1) {
        const plaintext = Buffer.from(`token-${index}-abcdefghijklmnopqrstuvwxyz0123456789`)
        const encrypted = encrypt(schemaVersion >= 24 ? withHostHash(host, plaintext) : plaintext)
        expect(decryptChromiumCookieValue(encrypted, wrongKey, host, schemaVersion)).toBeNull()
      }
    }
  })

  it('rejects non-UTF-8 only when nothing stronger proves the key', () => {
    const invalid = Buffer.from([0xff, 0xfe, 0x41])
    expect(decryptChromiumCookieValue(encrypt(invalid), keyResult, host, 23)).toBeNull()
    expect(decryptChromiumCookieValue(encrypt(invalid), keyResult, host, null)).toBeNull()
    expect(
      decryptChromiumCookieValue(encrypt(withHostHash(host, invalid)), keyResult, host, 24)
    ).toBe('\u00ff\u00feA')
  })

  it('strips only an exact hash when the schema is unknown, and keeps hash-only empty values', () => {
    const value = Buffer.from('plain-value')
    expect(decryptChromiumCookieValue(encrypt(value), keyResult, host, null)).toBe('plain-value')
    expect(
      decryptChromiumCookieValue(encrypt(withHostHash(host, value)), keyResult, host, null)
    ).toBe('plain-value')
    expect(
      decryptChromiumCookieValue(encrypt(withHostHash(host, Buffer.alloc(0))), keyResult, host, 24)
    ).toBe('')
  })
})
