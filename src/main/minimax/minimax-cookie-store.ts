import {
  inCredentialFileOrder,
  credentialFileExists,
  hardenCredentialFile,
  writeCredentialEnvelope as writeSecureFile
} from '../credentials/credential-file-io'
import {
  isElectronSyncEncryptionAvailable,
  sealElectronSyncSecretOrPlaintext,
  unsealElectronSyncSecret
} from '../credentials/electron-sync-secret-sealing'
import { isDesktopCoreOwnerBackend } from '#shared/backend/desktop-core-owner-switch'
import {
  isSecretUnavailableError,
  secretUnavailableError
} from '../credentials/protected-secret-async-cache'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { SecretAtRestProtection } from '#shared/secure-storage/secret-at-rest-protection'
import { orcaUserDir } from '../credentials/orca-user-directory'

const MINIMAX_COOKIE_FILE = 'minimax-session-cookie.enc'
export const COOKIE_ENVELOPE_PREFIX = 'orca-minimax-cookie:v1:'
let cachedMiniMaxCookie: string | null = null
let warnedMiniMaxCookieStatusHardenFailure = false

type MiniMaxCookieEnvelope = {
  kind: 'encrypted' | 'plaintext'
  payload: Buffer
}

export function getMiniMaxCookiePath(): string {
  return join(orcaUserDir(), MINIMAX_COOKIE_FILE)
}

function encodeCookieEnvelope(kind: MiniMaxCookieEnvelope['kind'], payload: Buffer): string {
  return `${COOKIE_ENVELOPE_PREFIX}${kind}:${payload.toString('base64')}`
}

function decodeCookieEnvelope(raw: Buffer): MiniMaxCookieEnvelope | null {
  const text = raw.toString('utf8')
  if (!text.startsWith(COOKIE_ENVELOPE_PREFIX)) {
    return null
  }
  const rest = text.slice(COOKIE_ENVELOPE_PREFIX.length)
  const separator = rest.indexOf(':')
  if (separator === -1) {
    throw new Error('MiniMax session cookie could not be decrypted')
  }
  const kind = rest.slice(0, separator)
  if (kind !== 'encrypted' && kind !== 'plaintext') {
    throw new Error('MiniMax session cookie could not be decrypted')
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

async function readEnvelope(envelope: MiniMaxCookieEnvelope): Promise<string> {
  if (envelope.kind === 'plaintext') {
    return envelope.payload.toString('utf8')
  }
  if (!isElectronSyncEncryptionAvailable()) {
    throw isDesktopCoreOwnerBackend()
      ? secretUnavailableError('MiniMax session cookie could not be decrypted')
      : new Error('MiniMax session cookie could not be decrypted')
  }
  return unsealElectronSyncSecret(envelope.payload)
}

async function readLegacyCookie(raw: Buffer): Promise<string> {
  if (isElectronSyncEncryptionAvailable()) {
    try {
      return await unsealElectronSyncSecret(raw)
    } catch (error) {
      if (isSecretUnavailableError(error)) {
        throw error
      }
      const plaintext = raw.toString('utf8')
      if (looksLikeCookieHeader(plaintext)) {
        return plaintext
      }
      throw new Error('MiniMax session cookie could not be decrypted')
    }
  }
  const plaintext = raw.toString('utf8')
  if (looksLikeCookieHeader(plaintext)) {
    return plaintext
  }
  throw isDesktopCoreOwnerBackend()
    ? secretUnavailableError('MiniMax session cookie could not be decrypted')
    : new Error('MiniMax session cookie could not be decrypted')
}

/** Inspect protection without decryption/keychain prompts; legacy files use the reader's sniff. */
export async function getMiniMaxSessionCookieProtection(): Promise<SecretAtRestProtection | null> {
  return inCredentialFileOrder(`${getMiniMaxCookiePath()}.mutation`, async () => {
    const cookiePath = getMiniMaxCookiePath()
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

export async function hasMiniMaxSessionCookie(): Promise<boolean> {
  return inCredentialFileOrder(`${getMiniMaxCookiePath()}.mutation`, async () => {
    const keyPath = getMiniMaxCookiePath()
    if (!(await credentialFileExists(keyPath))) {
      return false
    }
    try {
      await hardenCredentialFile(keyPath)
    } catch (error) {
      if (!warnedMiniMaxCookieStatusHardenFailure) {
        warnedMiniMaxCookieStatusHardenFailure = true
        console.warn('[minimax] Failed to harden MiniMax cookie file while checking status', error)
      }
    }
    return true
  })
}

export async function saveMiniMaxSessionCookie(cookie: string): Promise<void> {
  return inCredentialFileOrder(`${getMiniMaxCookiePath()}.mutation`, async () => {
    const trimmed = cookie.trim()
    if (!trimmed) {
      throw new Error('MiniMax session cookie is required')
    }
    const prepared = await sealElectronSyncSecretOrPlaintext(trimmed)
    if (prepared.kind === 'plaintext') {
      console.warn(
        '[minimax] safeStorage encryption unavailable — storing MiniMax cookie in plaintext'
      )
    }
    await writeSecureFile(
      getMiniMaxCookiePath(),
      encodeCookieEnvelope(prepared.kind, prepared.payload)
    )
    cachedMiniMaxCookie = trimmed
  })
}

export async function readMiniMaxSessionCookie(): Promise<string | null> {
  return inCredentialFileOrder(`${getMiniMaxCookiePath()}.mutation`, async () => {
    if (cachedMiniMaxCookie !== null) {
      return cachedMiniMaxCookie
    }
    const keyPath = getMiniMaxCookiePath()
    if (!(await credentialFileExists(keyPath))) {
      return null
    }
    // Keep permission failures outside decryption handling so they retain their actual diagnosis.
    try {
      await hardenCredentialFile(keyPath)
    } catch (error) {
      console.warn('[minimax] Failed to harden MiniMax cookie file while reading', error)
    }
    try {
      const raw = await readFile(keyPath)
      const envelope = decodeCookieEnvelope(raw)
      cachedMiniMaxCookie = envelope ? await readEnvelope(envelope) : await readLegacyCookie(raw)
      return cachedMiniMaxCookie
    } catch (error) {
      if (isSecretUnavailableError(error)) {
        throw error
      }
      console.error('[minimax] failed to decode/decrypt session cookie', error)
      throw new Error('MiniMax session cookie could not be decrypted')
    }
  })
}

export async function clearMiniMaxSessionCookie(): Promise<void> {
  return inCredentialFileOrder(`${getMiniMaxCookiePath()}.mutation`, async () => {
    cachedMiniMaxCookie = null
    await rm(getMiniMaxCookiePath(), { force: true })
  })
}
