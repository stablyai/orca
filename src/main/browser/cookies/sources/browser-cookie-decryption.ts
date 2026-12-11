import { createDecipheriv, createHash } from 'node:crypto'
import type { BrowserCookieImportSummary } from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { EncryptionKeyResult } from './chromium-encryption-key-contract'

const CHROMIUM_COOKIE_HOST_HASH_LEN = 32
// Cookie DB schema 24 prefixes every encrypted value with SHA-256(host_key); older schemas never do.
const CHROMIUM_HOST_HASH_SCHEMA_VERSION = 24
const CBC_IV = Buffer.alloc(16, ' ')
// Remember which portal key succeeded for a key set so later rows try it first instead of retrying misses.
const preferredPortalKeyIndex = new WeakMap<readonly Buffer[], number>()

type StrippedPlaintext = { bytes: Buffer; hashMatched: boolean }

// Like Chromium, a schema-24 row whose prefix doesn't match is dropped: it was decrypted with the wrong key.
function stripHostKeyHash(
  buf: Buffer,
  matchesHostHash: (candidate: Buffer) => boolean,
  schemaVersion: number | null
): StrippedPlaintext | null {
  if (schemaVersion !== null && schemaVersion < CHROMIUM_HOST_HASH_SCHEMA_VERSION) {
    return { bytes: buf, hashMatched: false }
  }
  if (matchesHostHash(buf)) {
    return { bytes: buf.subarray(CHROMIUM_COOKIE_HOST_HASH_LEN), hashMatched: true }
  }
  // Without a readable meta.version only an exact hash match is stripped.
  return schemaVersion === null ? { bytes: buf, hashMatched: false } : null
}

const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function decodeStrictUtf8(bytes: Buffer): string | null {
  try {
    return strictUtf8Decoder.decode(bytes)
  } catch {
    return null
  }
}

/** Decode valid UTF-8 cookie bytes without double-encoding; fall back to latin1 for raw octets. */
export function decodeCookieValueBytes(bytes: Buffer): string {
  return decodeStrictUtf8(bytes) ?? bytes.toString('latin1')
}

// Keep the readable version prefix available for decrypt-failure attribution.
export function cookieEncryptionVersion(encryptedBuffer: Buffer): string | null {
  if (encryptedBuffer.length < 3) {
    return null
  }
  const version = encryptedBuffer.subarray(0, 3).toString('utf-8')
  return /^v\d\d$/.test(version) ? version : null
}

export function buildUndecryptableWarning(counts: {
  decryptFailed: number
  appBoundFailed: number
  keyringUnavailableFailed: number
  keyringFailure?: Extract<
    NonNullable<BrowserCookieImportSummary['warning']>,
    { code: 'cookies-undecryptable' }
  >['keyringFailure']
}): BrowserCookieImportSummary['warning'] {
  if (counts.decryptFailed === 0) {
    return undefined
  }
  const unknownFailed =
    counts.decryptFailed - counts.appBoundFailed - counts.keyringUnavailableFailed
  const rankedCauses = [
    { reason: 'app-bound-encryption' as const, count: counts.appBoundFailed },
    { reason: 'linux-keyring-unavailable' as const, count: counts.keyringUnavailableFailed },
    { reason: 'unknown' as const, count: unknownFailed }
  ].sort((left, right) => right.count - left.count)
  const [dominant, runnerUp] = rankedCauses

  if (dominant.reason === 'unknown' || dominant.count === runnerUp.count) {
    return { code: 'cookies-undecryptable', failedCookies: counts.decryptFailed, reason: 'unknown' }
  }

  const otherFailedCookies = counts.decryptFailed - dominant.count
  return {
    code: 'cookies-undecryptable',
    failedCookies: dominant.count,
    reason: dominant.reason,
    ...(dominant.reason === 'linux-keyring-unavailable' && counts.keyringFailure
      ? { keyringFailure: counts.keyringFailure }
      : {}),
    ...(otherFailedCookies > 0 ? { otherFailedCookies } : {})
  }
}

/**
 * Decrypts one Chromium cookie value. `schemaVersion` is the source DB's meta.version (null when
 * unreadable). Null means the row could not be decrypted, including a host-hash mismatch.
 */
export function decryptChromiumCookieValue(
  encryptedBuffer: Buffer,
  keyResult: EncryptionKeyResult,
  hostKey: string,
  schemaVersion: number | null
): string | null {
  let hostHash: Buffer | undefined
  const matchesHostHash = (buf: Buffer): boolean =>
    buf.length >= CHROMIUM_COOKIE_HOST_HASH_LEN &&
    buf
      .subarray(0, CHROMIUM_COOKIE_HOST_HASH_LEN)
      .equals((hostHash ??= createHash('sha256').update(hostKey).digest()))
  const verifyPlaintext =
    schemaVersion !== null && schemaVersion < CHROMIUM_HOST_HASH_SCHEMA_VERSION
      ? undefined
      : matchesHostHash
  const decrypted = decryptChromiumEncryptedValue(encryptedBuffer, keyResult, verifyPlaintext)
  const plaintext = decrypted && stripHostKeyHash(decrypted, matchesHostHash, schemaVersion)
  if (!plaintext) {
    return null
  }
  // A matched host hash or a verified GCM tag proves the key, so raw octets are a real value.
  const gcmVerified =
    keyResult.mode === 'aes-256-gcm' || cookieEncryptionVersion(encryptedBuffer) === 'v12'
  if (plaintext.hashMatched || gcmVerified) {
    return decodeCookieValueBytes(plaintext.bytes)
  }
  // Otherwise a wrong CBC key that still passes padding almost never yields valid UTF-8.
  return decodeStrictUtf8(plaintext.bytes)
}

/** Decrypts a v10/v11/v12 `os_crypt` value with no cookie-specific prefix handling (e.g. saved passwords). */
export function decryptChromiumEncryptedValue(
  encryptedBuffer: Buffer,
  keyResult: EncryptionKeyResult,
  // Proves a host-verified fallback key right; without it those keys are never tried.
  verifyPlaintext?: (plaintext: Buffer) => boolean
): Buffer | null {
  if (!encryptedBuffer || encryptedBuffer.length === 0) {
    return null
  }
  const version = encryptedBuffer.subarray(0, 3).toString('utf-8')
  if (!/^v\d\d$/.test(version)) {
    return null
  }

  if (keyResult.mode === 'aes-256-gcm') {
    return decryptAes256Gcm(encryptedBuffer.subarray(3), keyResult.key)
  }

  if (version === 'v12') {
    const portalKeys = keyResult.portalKeys
    if (!portalKeys?.length) {
      return null
    }
    const payload = encryptedBuffer.subarray(3)
    const preferred = preferredPortalKeyIndex.get(portalKeys) ?? 0
    const first = decryptAes256Gcm(payload, portalKeys[preferred])
    if (first) {
      return first
    }
    for (let index = 0; index < portalKeys.length; index++) {
      if (index === preferred) {
        continue
      }
      const plaintext = decryptAes256Gcm(payload, portalKeys[index])
      if (plaintext) {
        preferredPortalKeyIndex.set(portalKeys, index)
        return plaintext
      }
    }
    return null
  }
  if (version !== 'v10' && version !== 'v11') {
    return null
  }

  const ciphertext = encryptedBuffer.subarray(3)
  if (!ciphertext.length) {
    return null
  }
  const key = keyResult.keysByVersion[version]
  const plaintext = key ? decryptAes128Cbc(ciphertext, key) : null
  const fallbackKey = verifyPlaintext ? keyResult.hostVerifiedKeysByVersion?.[version] : undefined
  if (!fallbackKey) {
    return plaintext
  }
  if (plaintext && verifyPlaintext?.(plaintext)) {
    return plaintext
  }
  const fallback = decryptAes128Cbc(ciphertext, fallbackKey)
  // When schemaVersion is unknown, an unhashed primary result still stands for stripHostKeyHash to check.
  return fallback && verifyPlaintext?.(fallback) ? fallback : plaintext
}

function decryptAes128Cbc(ciphertext: Buffer, key: Buffer): Buffer | null {
  if (ciphertext.length === 0 || ciphertext.length % 16 !== 0) {
    return null
  }
  try {
    const decipher = createDecipheriv('aes-128-cbc', key, CBC_IV)
    // Validate PKCS#7 padding in JS so wrong-key rows don't allocate OpenSSL exceptions per cookie.
    decipher.setAutoPadding(false)
    const raw = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    const pad = raw.at(-1) ?? 0
    if (pad < 1 || pad > 16 || pad > raw.length) {
      return null
    }
    for (let index = raw.length - pad; index < raw.length; index++) {
      if (raw[index] !== pad) {
        return null
      }
    }
    return raw.subarray(0, raw.length - pad)
  } catch {
    return null
  }
}

function decryptAes256Gcm(payload: Buffer, key: Buffer): Buffer | null {
  // Windows and Linux v12 GCM payload: 12-byte nonce, ciphertext, then 16-byte authentication tag.
  if (payload.length < 12 + 16) {
    return null
  }
  const nonce = payload.subarray(0, 12)
  const authTag = payload.subarray(-16)
  const ciphertext = payload.subarray(12, -16)
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce)
    decipher.setAuthTag(authTag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch {
    return null
  }
}
