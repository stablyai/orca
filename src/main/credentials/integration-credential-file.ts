import { chmod, readFile, stat } from 'node:fs/promises'
import {
  CredentialProtectionRefusedError,
  isTrustedOsBackedSealing,
  resolveCredentialSaveSealing
} from '../../shared/secure-storage/credential-protection-requirement'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { inCredentialFileOrder, stageCredentialFile } from './credential-file-io'
import { isSecretUnavailableError } from './protected-secret-async-cache'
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

// Owner-only plaintext permits connections when the OS keyring is unavailable, unless the user requires OS-backed protection.
export async function writeEncryptedCredential(
  service: IntegrationCredentialService,
  path: string,
  value: string
): Promise<void> {
  const decision = resolveCredentialSaveSealing('electron-sync')
  if (decision.refusal) {
    throw new CredentialProtectionRefusedError(decision.refusal)
  }
  const store = getSecretStore()
  if (decision.seal) {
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

/** Everything in `next` is already in `previous`, unchanged. */
function onlyRemoves(next: unknown, previous: unknown): boolean {
  if (typeof next !== 'object' || next === null) {
    return next === previous
  }
  if (typeof previous !== 'object' || previous === null) {
    return false
  }
  const saved = new Map(Object.entries(previous))
  return Object.entries(next).every(
    ([key, entry]) => saved.has(key) && onlyRemoves(entry, saved.get(key))
  )
}

export async function rewriteCredentialAfterRemoval(
  service: IntegrationCredentialService,
  path: string,
  value: string
): Promise<void> {
  const raw = await readFile(path)
  const oldValue = await readStoredCredentialToken(service, raw)
  if (oldValue === null || !onlyRemoves(JSON.parse(value), JSON.parse(oldValue))) {
    throw new Error('A removal rewrite may only remove saved entries.')
  }
  // With a trusted keychain the remaining entries are sealed, whatever the file was before.
  if (raw.toString('utf8') === oldValue && !isTrustedOsBackedSealing('electron-sync')) {
    await writeCredentialFileAtomic(path, Buffer.from(value, 'utf8'))
    return
  }
  const store = getSecretStore()
  if (!store.isEncryptionAvailable('electron-sync')) {
    throw new Error('Secret storage is unavailable; the credential was not removed.')
  }
  const sealed = store.encryptStringAsync
    ? await withAsyncSecretSlot(() => store.encryptStringAsync!(value, 'electron-sync'))
    : store.encryptString(value)
  await writeCredentialFileAtomic(path, sealed)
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
