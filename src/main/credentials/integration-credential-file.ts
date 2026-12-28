import { chmod, stat } from 'node:fs/promises'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { inCredentialFileOrder, stageCredentialFile } from './credential-file-io'
import { isSecretUnavailableError } from './protected-secret-async-cache'
import { isOrcadSealedSecret } from '../orcad/credentials/orcad-secret-sealing'
import {
  credentialDecryptionMessage,
  credentialSealedElsewhereMessage,
  type IntegrationCredentialService
} from '../../shared/secure-storage/integration-credential-errors'

const MAX_CONCURRENT_ASYNC_SECRET_OPS = 8
// Chromium's OSCrypt version tags, which start every Electron safeStorage ciphertext.
const SAFE_STORAGE_PREFIXES = ['v10', 'v11']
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
  const store = getSecretStore()
  if (store.isEncryptionAvailable('electron-sync')) {
    const encryptAsync = store.encryptStringAsync
    const sealed = encryptAsync
      ? await withAsyncSecretSlot(() => encryptAsync.call(store, value, 'electron-sync'))
      : store.encryptString(value)
    await writeCredentialFileAtomic(path, sealed)
    return
  }
  console.warn(
    `[${service.toLowerCase()}] secret encryption unavailable — storing credential in plaintext`
  )
  await writeCredentialFileAtomic(path, Buffer.from(value, 'utf-8'))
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
  constructor(service: IntegrationCredentialService, sealedElsewhere = false) {
    super(
      sealedElsewhere
        ? credentialSealedElsewhereMessage(service)
        : credentialDecryptionMessage(service)
    )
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
    throw new CredentialDecryptionError(service, isSealedByOtherOrcaApp(raw))
  }
  return usableToken(plaintext)
}

/** Whether undecryptable bytes carry the other runtime's seal: orcad's host key or safeStorage. */
function isSealedByOtherOrcaApp(raw: Buffer): boolean {
  return getSecretStore().describeSealing?.().kind === 'host-key'
    ? SAFE_STORAGE_PREFIXES.includes(raw.toString('latin1', 0, 3))
    : isOrcadSealedSecret(raw)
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
