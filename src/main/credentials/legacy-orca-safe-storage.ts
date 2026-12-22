import { createDecipheriv, pbkdf2 } from 'node:crypto'
import { promisify } from 'node:util'
import { runProcess } from '@orca/process-host'

// Why: before #340 the app had no productName, so macOS safeStorage sealed secrets under this keychain entry.
const LEGACY_KEYCHAIN_SERVICE = 'orca Safe Storage'
const LEGACY_KEYCHAIN_ACCOUNT = 'orca Key'
const V10_PREFIX = Buffer.from('v10')
const CBC_IV = Buffer.alloc(16, ' ')

/** Opens a Chromium macOS v10 safeStorage blob; null when it is not one or the key does not fit. */
export function openMacSafeStorageV10(cipher: Buffer, key: Buffer): string | null {
  if (!cipher.subarray(0, V10_PREFIX.length).equals(V10_PREFIX)) {
    return null
  }
  let plain: Buffer
  try {
    const decipher = createDecipheriv('aes-128-cbc', key, CBC_IV)
    plain = Buffer.concat([decipher.update(cipher.subarray(V10_PREFIX.length)), decipher.final()])
  } catch {
    return null
  }
  // A wrong key can still pass the padding check; real secrets are text.
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(plain)
    return [...text].some(isUnexpectedControl) ? null : text
  } catch {
    return null
  }
}

function isUnexpectedControl(char: string): boolean {
  return (char < ' ' && char !== '\n' && char !== '\r' && char !== '\t') || char === '\u007f'
}

let legacyKey: Promise<Buffer | null> | null = null
// Settled key for synchronous readers; undefined until the keychain read finishes.
let settledKey: Buffer | null | undefined

const pbkdf2Async = promisify(pbkdf2)

async function readMacKeychainKey(): Promise<Buffer | null> {
  try {
    const result = await runProcess({
      program: '/usr/bin/security',
      args: [
        'find-generic-password',
        '-s',
        LEGACY_KEYCHAIN_SERVICE,
        '-a',
        LEGACY_KEYCHAIN_ACCOUNT,
        '-w'
      ],
      timeoutMs: 30_000
    })
    const password = result.stdout.trim()
    if (result.code !== 0 || result.timedOut || !password) {
      return null
    }
    // Chromium's macOS OSCrypt derivation.
    return await pbkdf2Async(password, 'saltysalt', 1003, 16, 'sha1')
  } catch {
    return null
  }
}

// Why: cached for the process so an undecryptable file asks for keychain access at most once.
function readLegacyOrcaKey(): Promise<Buffer | null> {
  if (!legacyKey) {
    const pending = process.platform === 'darwin' ? readMacKeychainKey() : Promise.resolve(null)
    legacyKey = pending
    void pending.then((key) => {
      if (legacyKey === pending) {
        settledKey = key
      }
    })
  }
  return legacyKey
}

/** Test-only: pins the legacy key (undefined restores the keychain read). */
export function _setLegacyOrcaKeyForTests(key: Buffer | null | undefined): void {
  legacyKey = key === undefined ? null : Promise.resolve(key)
  settledKey = key
}

/** Opens a secret sealed under the pre-#340 keychain key; null off macOS or when that key did not seal it. */
export async function openLegacyOrcaSecret(cipher: Buffer): Promise<string | null> {
  if (!cipher.subarray(0, V10_PREFIX.length).equals(V10_PREFIX)) {
    return null
  }
  const key = await readLegacyOrcaKey()
  return key ? openMacSafeStorageV10(cipher, key) : null
}

/**
 * Synchronous form for stores that cannot await: uses the old key once it has been read, otherwise
 * starts that read and returns null, so the store's next read opens the secret.
 */
export function openLegacyOrcaSecretSync(cipher: Buffer): string | null {
  if (!cipher.subarray(0, V10_PREFIX.length).equals(V10_PREFIX)) {
    return null
  }
  if (settledKey === undefined) {
    void readLegacyOrcaKey()
    return null
  }
  return settledKey ? openMacSafeStorageV10(cipher, settledKey) : null
}

/** `decrypt`'s result, or the secret opened with the pre-#340 key when `decrypt` fails; `legacy` asks the caller to re-seal. */
export async function decryptOrOpenLegacy(
  cipher: Buffer,
  decrypt: () => string | Promise<string>
): Promise<{ plaintext: string; legacy: boolean }> {
  try {
    return { plaintext: await decrypt(), legacy: false }
  } catch (error) {
    const plaintext = isKeychainUnavailable(error) ? null : await openLegacyOrcaSecret(cipher)
    if (plaintext === null) {
      throw error
    }
    return { plaintext, legacy: true }
  }
}

/** Synchronous form of decryptOrOpenLegacy; see openLegacyOrcaSecretSync. */
export function decryptOrOpenLegacySync(
  cipher: Buffer,
  decrypt: () => string
): { plaintext: string; legacy: boolean } {
  try {
    return { plaintext: decrypt(), legacy: false }
  } catch (error) {
    const plaintext = isKeychainUnavailable(error) ? null : openLegacyOrcaSecretSync(cipher)
    if (plaintext === null) {
      throw error
    }
    return { plaintext, legacy: true }
  }
}

// A locked or withheld keychain is not a key mismatch; asking it again for the old key would prompt twice.
function isKeychainUnavailable(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('secrets_unavailable:')
}
