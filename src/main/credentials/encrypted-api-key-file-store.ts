import type { BigIntStats } from 'node:fs'
import * as credentialProtection from '../../shared/secure-storage/credential-protection-requirement'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { readFile, rm, stat } from 'node:fs/promises'
import {
  credentialFileExists,
  hardenCredentialFile,
  inCredentialFileOrder,
  stageCredentialFile
} from './credential-file-io'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isUnreadableError } from '../../shared/secure-storage/secure-file'
import type { SecretAtRestProtection } from '../../shared/secure-storage/secret-at-rest-protection'
import { fileStatSignature } from '../filesystem/file-stat-signature'
import { ApiKeyFileUnreadableError } from './api-key-file-unreadable-error'

type EncryptedApiKeyFileStore = {
  /** Envelope location and prefix used by orcad's plaintext migration. */
  envelopeFile: () => { path: string; envelopePrefix: string }
  protection: () => Promise<SecretAtRestProtection | null>
  /** OS-sealed status of the saved envelope (legacy tags, or sealed under a trusted backend now). */
  osSealed: () => Promise<boolean>
  /** One locked snapshot so configured/protection/osSealed can never disagree mid-write. */
  status: () => Promise<{
    configured: boolean
    protection: SecretAtRestProtection | null
    osSealed: boolean
  }>
  has: () => Promise<boolean>
  save: (key: string) => Promise<void>
  read: () => Promise<string | null>
  clear: () => Promise<void>
}

export function createEncryptedApiKeyFileStore({
  fileName,
  envelopePrefix,
  providerLabel,
  logScope
}: {
  fileName: string
  envelopePrefix: string
  providerLabel: string
  logScope: string
}): EncryptedApiKeyFileStore {
  type CachedApiKey = {
    path: string
    signature: string
    value: string
  }

  let cachedApiKey: CachedApiKey | null = null
  let warnedStatusHardenFailure = false

  type ApiKeyEnvelope = {
    kind: 'encrypted' | 'plaintext' | 'os-sealed'
    payload: Buffer
  }

  function getOrcaDir(): string {
    return join(homedir(), '.orca')
  }

  function getApiKeyPath(): string {
    return join(getOrcaDir(), fileName)
  }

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
    if (kind !== 'encrypted' && kind !== 'plaintext' && kind !== 'os-sealed') {
      throw new Error(`${providerLabel} API key could not be decrypted`)
    }
    return {
      kind,
      payload: Buffer.from(rest.slice(separator + 1), 'base64')
    }
  }

  function parseEnvelopeOrNull(raw: Buffer): ApiKeyEnvelope | null {
    try {
      return decodeApiKeyEnvelope(raw)
    } catch {
      return null
    }
  }

  async function readEnvelopeSnapshot(): Promise<{
    missing: boolean
    unreadable: boolean // Read failed for a reason other than absence: presence is indeterminate.
    envelope: ApiKeyEnvelope | null
  }> {
    try {
      const envelope = parseEnvelopeOrNull(await readFile(getApiKeyPath()))
      return { missing: false, unreadable: false, envelope }
    } catch (error) {
      const missing = ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')
      cachedApiKey = null
      return { missing, unreadable: !missing, envelope: null }
    }
  }

  function readEnvelope(envelope: ApiKeyEnvelope): string {
    if (envelope.kind === 'plaintext') {
      return envelope.payload.toString('utf8')
    }
    if (!getSecretStore().isEncryptionAvailable()) {
      throw new Error(`${providerLabel} API key could not be decrypted`)
    }
    return getSecretStore().decryptString(envelope.payload)
  }

  async function hardenForStatus(keyPath: string): Promise<void> {
    try {
      await hardenCredentialFile(keyPath)
    } catch (error) {
      if (!warnedStatusHardenFailure) {
        warnedStatusHardenFailure = true
        console.warn(
          `[${logScope}] Failed to harden ${providerLabel} API key file on status check`,
          error
        )
      }
    }
  }

  async function has(): Promise<boolean> {
    const keyPath = getApiKeyPath()
    if (!(await credentialFileExists(keyPath))) {
      cachedApiKey = null
      return false
    }
    await hardenForStatus(keyPath)
    return true
  }

  async function protection(): Promise<SecretAtRestProtection | null> {
    const { missing, envelope } = await readEnvelopeSnapshot()
    if (missing) {
      return null
    }
    return envelope?.kind === 'plaintext' ? 'plaintext' : envelope ? 'sealed' : null
  }

  async function save(key: string): Promise<void> {
    const trimmed = key.trim()
    if (!trimmed) {
      throw new Error(`${providerLabel} API key is required`)
    }
    const decision = credentialProtection.resolveCredentialSaveSealing()
    if (decision.refusal) {
      throw new Error(decision.refusal)
    }
    // Leave cache empty after write so a concurrent writer in another process cannot be pinned to stale plaintext.
    cachedApiKey = null
    if (decision.seal) {
      await stageCredentialFile(
        getApiKeyPath(),
        encodeApiKeyEnvelope('encrypted', getSecretStore().encryptString(trimmed)), // Legacy kind: pre-PR readers/guards accept only it.
        { durable: true, createDirectory: true }
      )
      return
    }
    console.warn(
      `[${logScope}] safeStorage encryption unavailable — storing ${providerLabel} API key in plaintext`
    )
    await stageCredentialFile(
      getApiKeyPath(),
      encodeApiKeyEnvelope('plaintext', Buffer.from(trimmed, 'utf8')),
      { durable: true, createDirectory: true }
    )
  }

  async function read(): Promise<string | null> {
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
        value = readEnvelope(envelope)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (raw === null && (code === 'ENOENT' || code === 'ENOTDIR')) {
          return null
        }
        if (raw === null && isUnreadableError(error)) {
          console.warn(`[${logScope}] failed to read API key file`, error)
          throw new ApiKeyFileUnreadableError(`${providerLabel} API key file could not be read`)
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

  // Legacy `os-sealed` tags keep saved provenance; legacy-kind files derive it from current trust.
  function envelopeOsSealed(envelope: ApiKeyEnvelope | null): boolean {
    const now = envelope?.kind === 'encrypted' && credentialProtection.isTrustedOsBackedSealing()
    return envelope?.kind === 'os-sealed' || now
  }

  async function osSealed(): Promise<boolean> {
    const { envelope } = await readEnvelopeSnapshot()
    return envelopeOsSealed(envelope)
  }

  // One read parsed once: presence, protection, and provenance cannot mix across an
  // external clear/replace from another process sharing this file.
  async function status() {
    const { missing, unreadable, envelope } = await readEnvelopeSnapshot()
    // An indeterminate read must not report a saved key; callers show status unavailable.
    if (unreadable) {
      throw new ApiKeyFileUnreadableError(`${providerLabel} API key file could not be read`)
    }
    if (missing) {
      return { configured: false, protection: null, osSealed: false }
    }
    await hardenForStatus(getApiKeyPath())
    const protection: SecretAtRestProtection | null =
      envelope?.kind === 'plaintext' ? 'plaintext' : envelope ? 'sealed' : null
    return { configured: true, protection, osSealed: envelopeOsSealed(envelope) }
  }

  async function clear(): Promise<void> {
    cachedApiKey = null
    await rm(getApiKeyPath(), { force: true })
  }

  return {
    has: () => inCredentialFileOrder(getApiKeyPath(), has),
    save: (key) => inCredentialFileOrder(getApiKeyPath(), () => save(key)),
    read: () => inCredentialFileOrder(getApiKeyPath(), read),
    clear: () => inCredentialFileOrder(getApiKeyPath(), clear),
    protection: () => inCredentialFileOrder(getApiKeyPath(), protection),
    osSealed: () => inCredentialFileOrder(getApiKeyPath(), osSealed),
    status: () => inCredentialFileOrder(getApiKeyPath(), status),
    envelopeFile: () => ({ path: getApiKeyPath(), envelopePrefix })
  }
}
