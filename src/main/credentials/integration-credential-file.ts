import { chmod, stat } from 'node:fs/promises'
import { inCredentialFileOrder, stageCredentialFile } from './credential-file-io'
import {
  isElectronSyncEncryptionAvailable,
  sealElectronSyncSecret,
  unsealElectronSyncSecret
} from './electron-sync-secret-sealing'
import { isSecretUnavailableError } from './protected-secret-async-cache'
import {
  credentialDecryptionMessage,
  type IntegrationCredentialService
} from '../../shared/secure-storage/integration-credential-errors'

// Empty files mean no saved credential; keep status consistent with token reads.
export async function credentialFileHasContent(path: string): Promise<boolean> {
  try {
    return (await stat(path)).size > 0
  } catch {
    return false
  }
}

// Owner-only plaintext permits connections when the OS keyring is unavailable.
export async function writeEncryptedCredential(
  service: IntegrationCredentialService,
  path: string,
  value: string,
  shouldPublish?: () => boolean,
  requireSealed = false
): Promise<boolean> {
  if (isElectronSyncEncryptionAvailable()) {
    return await writeCredentialFileAtomic(path, await sealElectronSyncSecret(value), shouldPublish)
  }
  if (requireSealed) {
    throw new CredentialDecryptionError(service)
  }
  console.warn(
    `[${service.toLowerCase()}] secret encryption unavailable — storing credential in plaintext`
  )
  return await writeCredentialFileAtomic(path, Buffer.from(value, 'utf-8'), shouldPublish)
}

export function writeCredentialFileAtomic(
  path: string,
  data: Buffer,
  shouldPublish?: () => boolean | Promise<boolean>,
  requirePrivateWindowsFile = false
): Promise<boolean> {
  return inCredentialFileOrder(path, async () => {
    let published = false
    await stageCredentialFile(path, data, {
      syncFile: true,
      shouldPublish: async () => (published = (await shouldPublish?.()) ?? true),
      requirePrivateWindowsFile
    })
    return published
  })
}

export async function restrictCredentialFileToOwner(path: string): Promise<void> {
  try {
    await chmod(path, 0o600)
  } catch {}
}

export class CredentialDecryptionError extends Error {
  constructor(service: IntegrationCredentialService) {
    super(credentialDecryptionMessage(service))
    this.name = 'CredentialDecryptionError'
  }
}

// Undecryptable ciphertext throws CredentialDecryptionError; an empty file returns null.
export async function readStoredCredentialToken(
  service: IntegrationCredentialService,
  raw: Buffer
): Promise<string | null> {
  if (raw.length === 0) {
    return null
  }

  if (isElectronSyncEncryptionAvailable()) {
    try {
      return usableToken(await unsealElectronSyncSecret(raw))
    } catch (error) {
      if (isSecretUnavailableError(error)) {
        throw error
      }
      return readPlaintextLegacyCredential(service, raw)
    }
  }

  return readPlaintextLegacyCredential(service, raw)
}

function readPlaintextLegacyCredential(
  service: IntegrationCredentialService,
  raw: Buffer
): string | null {
  const plaintext = decodeUtf8(raw)
  // Legacy plaintext is printable UTF-8; reject ciphertext masquerading as an auth-header value.
  if (plaintext === null || hasControlCharacter(plaintext)) {
    throw new CredentialDecryptionError(service)
  }
  return usableToken(plaintext)
}

/** Also text with damage in it, whose secrets can still be read. */
export function holdsPlaintextCredential(raw: Buffer): boolean {
  const text = decodeUtf8(raw)
  return (text !== null && !hasControlCharacter(text)) || raw.toString().trimStart().startsWith('{')
}

function usableToken(token: string): string | null {
  return token.length > 0 ? token : null
}

function decodeUtf8(raw: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw)
  } catch {
    return null
  }
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) {
      return true
    }
  }
  return false
}
