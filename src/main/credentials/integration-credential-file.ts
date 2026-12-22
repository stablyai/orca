import { chmod, readFile, stat } from 'node:fs/promises'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { inCredentialFileOrder, stageCredentialFile } from './credential-file-io'
import { isSecretUnavailableError } from './protected-secret-async-cache'
import { openLegacyOrcaSecret } from './legacy-orca-safe-storage'
import {
  credentialDecryptionMessage,
  type IntegrationCredentialService
} from '../../shared/secure-storage/integration-credential-errors'

const MAX_CONCURRENT_ASYNC_SECRET_OPS = 8
let activeAsyncSecretOps = 0
const asyncSecretWaiters: (() => void)[] = []

async function withAsyncSecretSlot<T>(run: () => Promise<T>): Promise<T> {
  while (activeAsyncSecretOps >= MAX_CONCURRENT_ASYNC_SECRET_OPS) {
    await new Promise<void>((resolve) => {
      asyncSecretWaiters.push(resolve)
    })
  }
  activeAsyncSecretOps += 1
  try {
    return await run()
  } finally {
    activeAsyncSecretOps -= 1
    asyncSecretWaiters.shift()?.()
  }
}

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
  value: string
): Promise<void> {
  if (getSecretStore().isEncryptionAvailable('electron-sync')) {
    await writeCredentialFileAtomic(path, await sealCredential(value))
    return
  }
  console.warn(
    `[${service.toLowerCase()}] secret encryption unavailable — storing credential in plaintext`
  )
  await writeCredentialFileAtomic(path, Buffer.from(value, 'utf-8'))
}

async function sealCredential(value: string): Promise<Buffer> {
  const store = getSecretStore()
  const encryptAsync = store.encryptStringAsync
  return encryptAsync
    ? await withAsyncSecretSlot(() => encryptAsync.call(store, value, 'electron-sync'))
    : store.encryptString(value)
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
// Pass the file's path so a credential sealed before the Quibo rename is re-sealed under the current key.
export async function readStoredCredentialToken(
  service: IntegrationCredentialService,
  raw: Buffer,
  path?: string
): Promise<string | null> {
  if (raw.length === 0) {
    return null
  }

  const store = getSecretStore()
  if (store.isEncryptionAvailable('electron-sync')) {
    try {
      const decryptAsync = store.decryptStringAsync
      const decrypted = decryptAsync
        ? await withAsyncSecretSlot(() => decryptAsync.call(store, raw, 'electron-sync'))
        : store.decryptString(raw)
      return usableToken(decrypted)
    } catch (error) {
      if (isSecretUnavailableError(error)) {
        throw error
      }
      const legacy = await openLegacyOrcaSecret(raw)
      if (legacy !== null) {
        if (path) {
          await resealLegacyCredential(service, path, raw, legacy)
        }
        return usableToken(legacy)
      }
      return readPlaintextLegacyCredential(service, raw)
    }
  }

  return readPlaintextLegacyCredential(service, raw)
}

async function resealLegacyCredential(
  service: IntegrationCredentialService,
  path: string,
  raw: Buffer,
  value: string
): Promise<void> {
  try {
    // Skip when a save replaced the file since it was read.
    const unchanged = async (): Promise<boolean> =>
      (await readFile(path).catch(() => null))?.equals(raw) ?? false
    await writeCredentialFileAtomic(path, await sealCredential(value), unchanged)
  } catch {
    console.warn(
      `[${service.toLowerCase()}] could not re-seal a credential saved before the rename`
    )
  }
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
