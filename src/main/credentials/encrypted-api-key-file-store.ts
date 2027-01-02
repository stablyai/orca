import type { BigIntStats } from 'node:fs'
import { readFile, rm, stat } from 'node:fs/promises'
import {
  createCredentialFileEdits,
  type CredentialFileEdit,
  type CredentialFileSnapshot
} from './credential-file-edits'
import {
  credentialFileExists,
  hardenCredentialFile,
  inCredentialFileOrder,
  stageCredentialFile
} from './credential-file-io'
import {
  canUnsealElectronSyncSecret,
  isElectronSyncEncryptionAvailable,
  liveElectronSyncEncryptionAvailable,
  sealElectronSyncSecret,
  sealElectronSyncSecretOrPlaintext,
  type SealedOrPlaintextSecret,
  unsealElectronSyncSecret
} from './electron-sync-secret-sealing'
import { isSecretUnavailableError } from './protected-secret-async-cache'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isUnreadableError } from '#shared/secure-storage/secure-file'
import type { SecretAtRestProtection } from '#shared/secure-storage/secret-at-rest-protection'
import { fileStatSignature } from '../filesystem/file-stat-signature'
import { ApiKeyFileUnreadableError } from './api-key-file-unreadable-error'
import { orcaUserDir } from './orca-user-directory'

type EncryptedApiKeyFileStore = {
  /** Envelope location and prefix used by orcad's plaintext migration. */
  envelopeFile: () => { path: string; envelopePrefix: string }
  protection: () => Promise<SecretAtRestProtection | null>
  has: () => Promise<boolean>
  beginEdit: (replacesKey: boolean) => CredentialFileEdit
  save: (
    key: string,
    liveAvailable?: boolean,
    options?: { requireSealed?: boolean; edit?: CredentialFileEdit }
  ) => Promise<void>
  read: (liveAvailable?: boolean) => Promise<string | null>
  readForUpdate: (
    liveAvailable?: boolean,
    snapshot?: CredentialFileSnapshot
  ) => Promise<{ value: string; sealed: boolean } | null>
  clear: () => Promise<void>
}

export function createEncryptedApiKeyFileStore({
  fileName,
  envelopePrefix,
  providerLabel,
  logScope,
  trackEdits = false
}: {
  fileName: string
  envelopePrefix: string
  providerLabel: string
  logScope: string
  trackEdits?: boolean
}): EncryptedApiKeyFileStore {
  type CachedApiKey = {
    path: string
    signature: string
    value: string
  }

  let cachedApiKey: CachedApiKey | null = null
  let warnedStatusHardenFailure = false

  type ApiKeyEnvelope = {
    kind: 'encrypted' | 'plaintext'
    payload: Buffer
  }

  function getApiKeyPath(): string {
    return join(orcaUserDir(), fileName)
  }

  const edits = trackEdits ? createCredentialFileEdits(getApiKeyPath) : null

  function keyFileSignature(stats: BigIntStats): string | null {
    // Skip stat-only caching on filesystems without stable inodes (e.g. FAT32/synthetic mounts).
    if (stats.ino === 0n) {
      return null
    }
    return `${fileStatSignature(stats)}:${stats.birthtimeNs}`
  }

  async function statKeyFile(
    keyPath: string
  ): Promise<{ exists: false } | { exists: true; signature: string | null }> {
    try {
      const stats = await stat(keyPath, { bigint: true })
      return { exists: true, signature: keyFileSignature(stats) }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return { exists: false }
      }
      cachedApiKey = null
      if (isUnreadableError(error)) {
        console.warn(`[${logScope}] failed to read API key file`, error)
        throw new ApiKeyFileUnreadableError(`${providerLabel} API key file could not be read`)
      }
      throw error
    }
  }

  function encodeApiKeyEnvelope(kind: ApiKeyEnvelope['kind'], payload: Buffer): string {
    return `${envelopePrefix}${kind}:${payload.toString('base64')}`
  }

  function decodeApiKeyEnvelope(raw: Buffer): ApiKeyEnvelope {
    const text = raw.toString('utf8')
    if (!text.startsWith(envelopePrefix)) {
      throw new Error(`${providerLabel} API key could not be decrypted`)
    }
    const rest = text.slice(envelopePrefix.length)
    const separator = rest.indexOf(':')
    if (separator === -1) {
      throw new Error(`${providerLabel} API key could not be decrypted`)
    }
    const kind = rest.slice(0, separator)
    if (kind !== 'encrypted' && kind !== 'plaintext') {
      throw new Error(`${providerLabel} API key could not be decrypted`)
    }
    return {
      kind,
      payload: Buffer.from(rest.slice(separator + 1), 'base64')
    }
  }

  async function readEnvelope(
    envelope: ApiKeyEnvelope,
    liveAvailable?: boolean,
    forUpdate = false
  ): Promise<string> {
    if (envelope.kind === 'plaintext') {
      return envelope.payload.toString('utf8')
    }
    const available = liveAvailable ?? (await canUnsealElectronSyncSecret())
    if (!available) {
      if (forUpdate) {
        throw new Error('secrets_unavailable: encryption is unavailable')
      }
      throw new Error(`${providerLabel} API key could not be decrypted`)
    }
    return unsealElectronSyncSecret(envelope.payload)
  }

  async function has(): Promise<boolean> {
    const keyPath = getApiKeyPath()
    if (!(await credentialFileExists(keyPath))) {
      cachedApiKey = null
      return false
    }
    try {
      await hardenCredentialFile(keyPath)
    } catch (error) {
      if (!warnedStatusHardenFailure) {
        warnedStatusHardenFailure = true
        console.warn(
          `[${logScope}] Failed to harden ${providerLabel} API key file while checking status`,
          error
        )
      }
    }
    return true
  }

  async function protection(): Promise<SecretAtRestProtection | null> {
    const path = getApiKeyPath()
    if (!(await credentialFileExists(path))) {
      cachedApiKey = null
      return null
    }
    try {
      const envelope = decodeApiKeyEnvelope(await readFile(path))
      return envelope.kind === 'plaintext' ? 'plaintext' : 'sealed'
    } catch {
      return null
    }
  }

  async function sealRequired(
    plainText: string,
    liveAvailable?: boolean
  ): Promise<SealedOrPlaintextSecret> {
    const available =
      liveAvailable ??
      (await liveElectronSyncEncryptionAvailable()) ??
      isElectronSyncEncryptionAvailable()
    if (!available) {
      throw new Error(
        `${providerLabel} API key could not be encrypted because the key store is unavailable`
      )
    }
    return { kind: 'encrypted', payload: await sealElectronSyncSecret(plainText) }
  }

  async function save(
    key: string,
    liveAvailable?: boolean,
    options?: { requireSealed?: boolean; edit?: CredentialFileEdit }
  ): Promise<void> {
    const trimmed = key.trim()
    if (!trimmed) {
      throw new Error(`${providerLabel} API key is required`)
    }
    // Leave cache empty after write so a concurrent writer in another process cannot be pinned to stale plaintext.
    cachedApiKey = null
    const prepared = options?.requireSealed
      ? await sealRequired(trimmed, liveAvailable)
      : await sealElectronSyncSecretOrPlaintext(trimmed, undefined, liveAvailable)
    if (prepared.kind === 'plaintext') {
      console.warn(
        `[${logScope}] safeStorage encryption unavailable — storing ${providerLabel} API key in plaintext`
      )
    }
    const envelope = encodeApiKeyEnvelope(prepared.kind, prepared.payload)
    const stageOptions = { durable: true, createDirectory: true }
    await (options?.edit
      ? options.edit.publish(Buffer.from(envelope, 'utf8'), stageOptions)
      : stageCredentialFile(getApiKeyPath(), envelope, stageOptions))
  }

  // Dictation can use a cached key. Before replacing it, check the actual file and key store.
  async function readForUpdate(
    liveAvailable?: boolean,
    snapshot?: CredentialFileSnapshot
  ): Promise<{ value: string; sealed: boolean } | null> {
    if (snapshot === 'absent') {
      return null
    }
    if (snapshot === 'unreadable') {
      throw new ApiKeyFileUnreadableError(`${providerLabel} API key file could not be read`)
    }
    const raw = snapshot ?? (await readFileForUpdate(getApiKeyPath(), providerLabel))
    if (raw === null) {
      return null
    }
    const envelope = decodeApiKeyEnvelope(raw)
    return {
      value: await readEnvelope(envelope, liveAvailable, true),
      sealed: envelope.kind === 'encrypted'
    }
  }

  async function read(liveAvailable?: boolean): Promise<string | null> {
    const keyPath = getApiKeyPath()
    const current = await statKeyFile(keyPath)
    if (!current.exists) {
      cachedApiKey = null
      return null
    }
    if (
      current.signature !== null &&
      cachedApiKey !== null &&
      cachedApiKey.path === keyPath &&
      cachedApiKey.signature === current.signature
    ) {
      return cachedApiKey.value
    }

    cachedApiKey = null
    // Keep permission failures distinct from decryption failures.
    try {
      await hardenCredentialFile(keyPath)
    } catch (error) {
      console.warn(
        `[${logScope}] Failed to harden ${providerLabel} API key file while reading`,
        error
      )
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const before = await statKeyFile(keyPath)
      if (!before.exists) {
        return null
      }
      let raw: Buffer | null = null
      let value: string
      try {
        raw = await readFile(keyPath)
        const envelope = decodeApiKeyEnvelope(raw)
        value = await readEnvelope(envelope, liveAvailable)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (raw === null && (code === 'ENOENT' || code === 'ENOTDIR')) {
          return null
        }
        if (raw === null && isUnreadableError(error)) {
          console.warn(`[${logScope}] failed to read API key file`, error)
          throw new ApiKeyFileUnreadableError(`${providerLabel} API key file could not be read`)
        }
        if (isSecretUnavailableError(error)) {
          throw error
        }
        if (attempt === 0 && before.signature !== null) {
          const after = await statKeyFile(keyPath)
          if (!after.exists) {
            return null
          }
          if (after.signature !== before.signature) {
            continue
          }
        }
        console.error(`[${logScope}] failed to decode/decrypt API key`, error)
        throw new Error(`${providerLabel} API key could not be decrypted`)
      }
      if (before.signature === null) {
        return value
      }
      const after = await statKeyFile(keyPath)
      if (!after.exists) {
        return null
      }
      if (after.signature === before.signature) {
        cachedApiKey = { path: keyPath, signature: before.signature, value }
        return value
      }
      if (attempt === 1) {
        return value
      }
    }
    return null
  }

  async function clear(): Promise<void> {
    cachedApiKey = null
    await rm(getApiKeyPath(), { force: true })
  }

  return {
    beginEdit: (replacesKey) => {
      if (!edits) {
        throw new Error(`${providerLabel} store does not track edits`)
      }
      return edits.begin(replacesKey)
    },
    has: () => inCredentialFileOrder(getApiKeyPath(), has),
    save: (key, liveAvailable, options) => {
      const edit = options?.edit ?? edits?.begin(true)
      const write = inCredentialFileOrder(getApiKeyPath(), () =>
        save(key, liveAvailable, edit ? { ...options, edit } : options)
      )
      return edit ? write.finally(edit.end) : write
    },
    read: (liveAvailable) => inCredentialFileOrder(getApiKeyPath(), () => read(liveAvailable)),
    readForUpdate: (liveAvailable, snapshot) =>
      snapshot !== undefined
        ? readForUpdate(liveAvailable, snapshot)
        : inCredentialFileOrder(getApiKeyPath(), () => readForUpdate(liveAvailable)),
    clear: () => (edits ? edits.remove(clear) : inCredentialFileOrder(getApiKeyPath(), clear)),
    protection: () => inCredentialFileOrder(getApiKeyPath(), protection),
    envelopeFile: () => ({ path: getApiKeyPath(), envelopePrefix })
  }
}

async function readFileForUpdate(path: string, providerLabel: string): Promise<Buffer | null> {
  try {
    await stat(path)
    await hardenCredentialFile(path)
    return await readFile(path)
  } catch (cause) {
    if (isDefinitiveAbsence(cause)) {
      return null
    }
    throw new ApiKeyFileUnreadableError(`${providerLabel} API key file could not be read`, {
      cause
    })
  }
}
