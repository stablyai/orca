import { createDecipheriv, createHash } from 'node:crypto'
import type { BrowserCookieImportSummary } from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { EncryptionKeyResult } from './chromium-encryption-key-contract'

const CHROMIUM_COOKIE_HOST_HASH_LEN = 32
// Cookie DB schema 24 prefixes every encrypted value with SHA-256(host_key); older schemas never do.
const CHROMIUM_HOST_HASH_SCHEMA_VERSION = 24

function hasHostKeyHashPrefix(buf: Buffer, hostKey: string): boolean {
  return (
    buf.length >= CHROMIUM_COOKIE_HOST_HASH_LEN &&
    buf
      .subarray(0, CHROMIUM_COOKIE_HOST_HASH_LEN)
      .equals(createHash('sha256').update(hostKey).digest())
  )
}

type StrippedPlaintext = { bytes: Buffer; hashMatched: boolean }

// Like Chromium, a schema-24 row whose prefix doesn't match is dropped: it was decrypted with the wrong key.
function stripHostKeyHash(
  buf: Buffer,
  hostKey: string,
  schemaVersion: number | null
): StrippedPlaintext | null {
  if (schemaVersion !== null && schemaVersion < CHROMIUM_HOST_HASH_SCHEMA_VERSION) {
    return { bytes: buf, hashMatched: false }
  }
  if (hasHostKeyHashPrefix(buf, hostKey)) {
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
  const decrypted = decryptChromiumEncryptedValue(encryptedBuffer, keyResult)
  const plaintext = decrypted && stripHostKeyHash(decrypted, hostKey, schemaVersion)
  if (!plaintext) {
    return null
  }
  // A matched host hash or a verified GCM tag proves the key, so raw octets are a real value.
  if (plaintext.hashMatched || keyResult.mode === 'aes-256-gcm') {
    return decodeCookieValueBytes(plaintext.bytes)
  }
  // Otherwise a wrong CBC key that still passes padding almost never yields valid UTF-8.
  return decodeStrictUtf8(plaintext.bytes)
}

/** Decrypts a v10/v11 `os_crypt` value with no cookie-specific prefix handling (e.g. saved passwords). */
export function decryptChromiumEncryptedValue(
  encryptedBuffer: Buffer,
  keyResult: EncryptionKeyResult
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

  const key = version === 'v10' || version === 'v11' ? keyResult.keysByVersion[version] : undefined
  if (!key) {
    return null
  }

  const ciphertext = encryptedBuffer.subarray(3)
  if (!ciphertext.length) {
    return null
  }

  try {
    const iv = Buffer.alloc(16, ' ')
    const decipher = createDecipheriv('aes-128-cbc', key, iv)
    decipher.setAutoPadding(true)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch {
    return null
  }
}

function decryptAes256Gcm(payload: Buffer, key: Buffer): Buffer | null {
  // Windows GCM payload: 12-byte nonce, ciphertext, then 16-byte authentication tag.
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
