import {
  inCredentialFileOrder,
  credentialFileExists,
  hardenCredentialFile,
  writeCredentialEnvelope as writeSecureFile
} from '../credentials/credential-file-io'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SecretAtRestProtection } from '../../shared/secure-storage/secret-at-rest-protection'

const XIAOMI_MIMO_COOKIE_FILE = 'xiaomi-mimo-session-cookie.enc'
export const COOKIE_ENVELOPE_PREFIX = 'orca-xiaomi-mimo-cookie:v1:'
let cachedXiaomiMimoCookie: string | null = null
let warnedXiaomiMimoCookieStatusHardenFailure = false

type XiaomiMimoCookieEnvelope = {
  kind: 'encrypted' | 'plaintext'
  payload: Buffer
}

function getOrcaDir(): string {
  return join(homedir(), '.orca')
}

export function getXiaomiMimoCookiePath(): string {
  return join(getOrcaDir(), XIAOMI_MIMO_COOKIE_FILE)
}

function encodeCookieEnvelope(kind: XiaomiMimoCookieEnvelope['kind'], payload: Buffer): string {
  return `${COOKIE_ENVELOPE_PREFIX}${kind}:${payload.toString('base64')}`
}

function decodeCookieEnvelope(raw: Buffer): XiaomiMimoCookieEnvelope | null {
  const text = raw.toString('utf8')
  if (!text.startsWith(COOKIE_ENVELOPE_PREFIX)) {
    return null
  }
  const rest = text.slice(COOKIE_ENVELOPE_PREFIX.length)
  const separator = rest.indexOf(':')
  if (separator === -1) {
    throw new Error('Xiaomi MiMo session cookie could not be decrypted')
  }
  const kind = rest.slice(0, separator)
  if (kind !== 'encrypted' && kind !== 'plaintext') {
    throw new Error('Xiaomi MiMo session cookie could not be decrypted')
  }
  return {
    kind,
    payload: Buffer.from(rest.slice(separator + 1), 'base64')
  }
}

// Legacy files contain raw encrypted or plaintext bytes; sniff them before envelope migration.
function looksLikeCookieHeader(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) {
    return false
  }
  for (let index = 0; index < trimmed.length; index += 1) {
    const code = trimmed.charCodeAt(index)
    if (code < 32 || code === 127) {
      return false
    }
  }
  return (
    /^Cookie:\s*\S+/i.test(trimmed) ||
    /(?:^|;\s*)[A-Za-z0-9_.-]+\s*=/.test(trimmed) ||
    /(?:^|[;\s])[A-Za-z0-9_.-]+\s*:\s*["'][^"']+["']/.test(trimmed)
  )
}

function readEnvelope(envelope: XiaomiMimoCookieEnvelope): string {
  if (envelope.kind === 'plaintext') {
    return envelope.payload.toString('utf8')
  }
  if (!getSecretStore().isEncryptionAvailable()) {
    throw new Error('Xiaomi MiMo session cookie could not be decrypted')
  }
  return getSecretStore().decryptString(envelope.payload)
}

function readLegacyCookie(raw: Buffer): string {
  if (getSecretStore().isEncryptionAvailable()) {
    try {
      return getSecretStore().decryptString(raw)
    } catch {
      const plaintext = raw.toString('utf8')
      if (looksLikeCookieHeader(plaintext)) {
        return plaintext
      }
      throw new Error('Xiaomi MiMo session cookie could not be decrypted')
    }
  }
  const plaintext = raw.toString('utf8')
  if (looksLikeCookieHeader(plaintext)) {
    return plaintext
  }
  throw new Error('Xiaomi MiMo session cookie could not be decrypted')
}

/** Inspect protection without decryption/keychain prompts; legacy files use the reader's sniff. */
export async function getXiaomiMimoSessionCookieProtection(): Promise<SecretAtRestProtection | null> {
  return inCredentialFileOrder(`${getXiaomiMimoCookiePath()}.mutation`, async () => {
    const cookiePath = getXiaomiMimoCookiePath()
    if (!(await credentialFileExists(cookiePath))) {
      return null
    }
    try {
      const raw = await readFile(cookiePath)
      const envelope = decodeCookieEnvelope(raw)
      if (envelope) {
        return envelope.kind === 'plaintext' ? 'plaintext' : 'sealed'
      }
      return looksLikeCookieHeader(raw.toString('utf8')) ? 'plaintext' : 'sealed'
    } catch {
      return null
    }
  })
}

export async function hasXiaomiMimoSessionCookie(): Promise<boolean> {
  return inCredentialFileOrder(`${getXiaomiMimoCookiePath()}.mutation`, async () => {
    const cookiePath = getXiaomiMimoCookiePath()
    if (!(await credentialFileExists(cookiePath))) {
      return false
    }
    try {
      await hardenCredentialFile(cookiePath)
    } catch (error) {
      if (!warnedXiaomiMimoCookieStatusHardenFailure) {
        warnedXiaomiMimoCookieStatusHardenFailure = true
        console.warn('[xiaomi-mimo] Failed to harden MiMo cookie file while checking status', error)
      }
    }
    return true
  })
}

export async function saveXiaomiMimoSessionCookie(cookie: string): Promise<void> {
  return inCredentialFileOrder(`${getXiaomiMimoCookiePath()}.mutation`, async () => {
    const trimmed = cookie.trim()
    if (!trimmed) {
      throw new Error('Xiaomi MiMo session cookie is required')
    }
    if (getSecretStore().isEncryptionAvailable()) {
      await writeSecureFile(
        getXiaomiMimoCookiePath(),
        encodeCookieEnvelope('encrypted', getSecretStore().encryptString(trimmed))
      )
      cachedXiaomiMimoCookie = trimmed
      return
    }
    console.warn(
      '[xiaomi-mimo] safeStorage encryption unavailable — storing MiMo cookie in plaintext'
    )
    await writeSecureFile(
      getXiaomiMimoCookiePath(),
      encodeCookieEnvelope('plaintext', Buffer.from(trimmed, 'utf8'))
    )
    cachedXiaomiMimoCookie = trimmed
  })
}

export async function readXiaomiMimoSessionCookie(): Promise<string | null> {
  return inCredentialFileOrder(`${getXiaomiMimoCookiePath()}.mutation`, async () => {
    if (cachedXiaomiMimoCookie !== null) {
      return cachedXiaomiMimoCookie
    }
    const cookiePath = getXiaomiMimoCookiePath()
    if (!(await credentialFileExists(cookiePath))) {
      return null
    }
    // Keep permission failures outside decryption handling so they retain their actual diagnosis.
    try {
      await hardenCredentialFile(cookiePath)
    } catch (error) {
      console.warn('[xiaomi-mimo] Failed to harden MiMo cookie file while reading', error)
    }
    try {
      const raw = await readFile(cookiePath)
      const envelope = decodeCookieEnvelope(raw)
      cachedXiaomiMimoCookie = envelope ? readEnvelope(envelope) : readLegacyCookie(raw)
      return cachedXiaomiMimoCookie
    } catch (error) {
      console.error('[xiaomi-mimo] failed to decode/decrypt session cookie', error)
      throw new Error('Xiaomi MiMo session cookie could not be decrypted')
    }
  })
}

export async function clearXiaomiMimoSessionCookie(): Promise<void> {
  return inCredentialFileOrder(`${getXiaomiMimoCookiePath()}.mutation`, async () => {
    cachedXiaomiMimoCookie = null
    await rm(getXiaomiMimoCookiePath(), { force: true })
  })
}
