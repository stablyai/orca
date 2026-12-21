import { createDecipheriv, pbkdf2 } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { runProcess } from '@orca/process-host'
import type { IntegrationCredentialService } from '../../shared/secure-storage/integration-credential-errors'
import { writeEncryptedCredential } from './integration-credential-file'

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
  // A wrong key can still pass the padding check; real tokens are printable UTF-8.
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(plain)
    return [...text].some((char) => char < ' ' || char === '\u007f') ? null : text
  } catch {
    return null
  }
}

type LegacyKeyReader = () => Promise<Buffer | null>

let legacyKey: Promise<Buffer | null> | null = null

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
const readLegacyOrcaKey: LegacyKeyReader = () => {
  legacyKey ??= process.platform === 'darwin' ? readMacKeychainKey() : Promise.resolve(null)
  return legacyKey
}

/** Re-seals a credential written under the pre-#340 keychain key with the current one; false when it was not. */
export async function rekeyLegacyOrcaCredential(
  service: IntegrationCredentialService,
  path: string,
  readKey: LegacyKeyReader = readLegacyOrcaKey
): Promise<boolean> {
  let cipher: Buffer
  try {
    cipher = await readFile(path)
  } catch {
    return false
  }
  if (!cipher.subarray(0, V10_PREFIX.length).equals(V10_PREFIX)) {
    return false
  }
  const key = await readKey()
  const token = key ? openMacSafeStorageV10(cipher, key) : null
  if (!token) {
    return false
  }
  await writeEncryptedCredential(service, path, token)
  return true
}
