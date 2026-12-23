import { createCipheriv, createHash, hkdfSync, pbkdf2Sync, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { decryptChromiumCookieValue } from './browser-cookie-decryption'

const key = pbkdf2Sync('synthetic-password', 'saltysalt', 1003, 16, 'sha1')
const keyResult = { mode: 'aes-128-cbc' as const, keysByVersion: { v10: key } }
const host = '.example.com'
const linuxKey = (password: string) => pbkdf2Sync(password, 'saltysalt', 1, 16, 'sha1')

function encryptCbc(version: string, cbcKey: Buffer, plaintext: Buffer): Buffer {
  const cipher = createCipheriv('aes-128-cbc', cbcKey, Buffer.alloc(16, ' '))
  return Buffer.concat([Buffer.from(version), cipher.update(plaintext), cipher.final()])
}

function encrypt(plaintext: Buffer): Buffer {
  return encryptCbc('v10', key, plaintext)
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

  it('decrypts Linux v12 values with the desktop portal secret', () => {
    const portalSecret = randomBytes(64)
    const portalKey = Buffer.from(
      hkdfSync('sha256', portalSecret, 'fdo_portal_secret_salt', 'HKDF-SHA-256 AES-256-GCM', 32)
    )
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', portalKey, nonce)
    const body = Buffer.concat([
      cipher.update(withHostHash(host, Buffer.from('v12-value'))),
      cipher.final()
    ])
    const encrypted = Buffer.concat([Buffer.from('v12'), nonce, body, cipher.getAuthTag()])

    const wrongKey = Buffer.alloc(32, 1)
    const keys = {
      mode: 'aes-128-cbc' as const,
      keysByVersion: {},
      portalKeys: [wrongKey, portalKey]
    }
    expect(decryptChromiumCookieValue(encrypted, keys, host, 24)).toBe('v12-value')
    // Second call uses the remembered winning portal key.
    expect(decryptChromiumCookieValue(encrypted, keys, host, 24)).toBe('v12-value')
  })

  it('accepts the Linux empty-password key only when the host hash proves it', () => {
    const keys = {
      mode: 'aes-128-cbc' as const,
      keysByVersion: { v11: linuxKey('keyring-password') },
      hostVerifiedKeysByVersion: { v11: linuxKey('') }
    }
    const emptyKeyRow = encryptCbc('v11', linuxKey(''), withHostHash(host, Buffer.from('ok')))
    expect(decryptChromiumCookieValue(emptyKeyRow, keys, host, 24)).toBe('ok')

    // CBC can't reject a wrong key, so an empty-key row without the host hash stays unread.
    const unverifiable = encryptCbc('v11', linuxKey(''), Buffer.from('no host hash here'))
    expect(
      decryptChromiumCookieValue(unverifiable, { ...keys, keysByVersion: {} }, host, null)
    ).toBeNull()
    expect(
      decryptChromiumCookieValue(unverifiable, { ...keys, keysByVersion: {} }, host, 23)
    ).toBeNull()
  })
})
