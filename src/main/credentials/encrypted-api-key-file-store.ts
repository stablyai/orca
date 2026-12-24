import * as credentialProtection from '../../shared/secure-storage/credential-protection-requirement'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { readFile, rm } from 'node:fs/promises'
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
import { ApiKeyFileUnreadableError } from './api-key-file-unreadable-error'
import { createApiKeyEnvelopeCodec, type ApiKeyEnvelope } from './api-key-envelope-codec'
import {
  createSavedProvenanceRecorder,
  envelopeHash,
  readSavedProvenance,
  withCrossProcessSaveLock
} from './api-key-save-provenance'

type EncryptedApiKeyFileStore = {
  /** Envelope location and prefix used by orcad's plaintext migration. */
  envelopeFile: () => { path: string; envelopePrefix: string }
  protection: () => Promise<SecretAtRestProtection | null>
  /** Whether the saved envelope was OS-sealed at save time (recorded provenance, never current backend). */
  osSealed: () => Promise<boolean>
  /** One locked snapshot so configured/protection/osSealed can never disagree mid-write. */
  status: () => Promise<{
    configured: boolean
    protection: SecretAtRestProtection | null
    osSealed: boolean
    /** Whether the backend can seal under a trusted OS keychain right now, independent of the saved key. */
    currentBackendOsSealed: boolean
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

  const codec = createApiKeyEnvelopeCodec({
    envelopePrefix,
    providerLabel,
    logScope,
    onStatError: () => {
      cachedApiKey = null
    }
  })

  function getOrcaDir(): string {
    return join(homedir(), '.orca')
  }

  function getApiKeyPath(): string {
    return join(getOrcaDir(), fileName)
  }

  // Save-time provenance lives in a sidecar bound to the exact envelope bytes by hash, so
  // status never derives how a key was saved from the backend that happens to be live now.
  function getProvenancePath(): string {
    return `${getApiKeyPath()}.provenance.json`
  }

  const recordProvenance = createSavedProvenanceRecorder({
    envelopePath: getApiKeyPath,
    provenancePath: getProvenancePath,
    providerLabel,
    logScope
  })

  async function readEnvelopeSnapshot(): Promise<{
    missing: boolean
    unreadable: boolean // Read failed for a reason other than absence: presence is indeterminate.
    envelope: ApiKeyEnvelope | null
    rawHash: string | null
  }> {
    try {
      const raw = await readFile(getApiKeyPath())
      return {
        missing: false,
        unreadable: false,
        envelope: codec.parseOrNull(raw),
        rawHash: envelopeHash(raw)
      }
    } catch (error) {
      const missing = ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')
      cachedApiKey = null
      return { missing, unreadable: !missing, envelope: null, rawHash: null }
    }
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
      const envelopeText = codec.encode('encrypted', getSecretStore().encryptString(trimmed)) // Legacy kind: pre-PR readers/guards accept only it.
      await withCrossProcessSaveLock(getApiKeyPath(), getOrcaDir(), async () => {
        await stageCredentialFile(getApiKeyPath(), envelopeText, {
          durable: true,
          createDirectory: true
        })
        await recordProvenance(envelopeText, decision.osSealed ? 'os-sealed' : 'sealed')
      })
      return
    }
    console.warn(
      `[${logScope}] safeStorage encryption unavailable — storing ${providerLabel} API key in plaintext`
    )
    const plaintextText = codec.encode('plaintext', Buffer.from(trimmed, 'utf8'))
    await withCrossProcessSaveLock(getApiKeyPath(), getOrcaDir(), async () => {
      await stageCredentialFile(getApiKeyPath(), plaintextText, {
        durable: true,
        createDirectory: true
      })
      await recordProvenance(plaintextText, 'plaintext')
    })
  }

  async function read(): Promise<string | null> {
    const keyPath = getApiKeyPath()
    const current = await codec.statKeyFile(keyPath)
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
      const before = await codec.statKeyFile(keyPath)
      if (!before.exists) {
        return null
      }
      let raw: Buffer | null = null
      let value: string
      try {
        raw = await readFile(keyPath)
        const envelope = codec.decode(raw)
        value = codec.readEnvelope(envelope)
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
          const after = await codec.statKeyFile(keyPath)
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
      const after = await codec.statKeyFile(keyPath)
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

  // Saved provenance only: legacy `os-sealed` tags, or a hash-matching sidecar from save
  // time. Legacy-kind files without recorded provenance report unknown (false) here;
  // current backend trust is reported separately in status().
  async function envelopeOsSealed(
    envelope: ApiKeyEnvelope | null,
    rawHash: string | null
  ): Promise<boolean> {
    if (envelope?.kind === 'os-sealed') {
      return true
    }
    if (!envelope || envelope.kind === 'plaintext') {
      return false
    }
    return (await readSavedProvenance(getProvenancePath(), rawHash)) === 'os-sealed'
  }

  async function osSealed(): Promise<boolean> {
    const { envelope, rawHash } = await readEnvelopeSnapshot()
    return envelopeOsSealed(envelope, rawHash)
  }

  // One read parsed once: presence, protection, and provenance cannot mix across an
  // external clear/replace from another process sharing this file.
  async function status() {
    // Harden first: an owned mode-000 file is recoverable by chmod, and only a read that
    // still fails afterwards is genuinely unreadable.
    await hardenForStatus(getApiKeyPath())
    const { missing, unreadable, envelope, rawHash } = await readEnvelopeSnapshot()
    // An indeterminate read must not report a saved key; callers show status unavailable.
    if (unreadable) {
      throw new ApiKeyFileUnreadableError(`${providerLabel} API key file could not be read`)
    }
    const currentBackendOsSealed = credentialProtection.isTrustedOsBackedSealing()
    if (missing) {
      return { configured: false, protection: null, osSealed: false, currentBackendOsSealed }
    }
    const protection: SecretAtRestProtection | null =
      envelope?.kind === 'plaintext' ? 'plaintext' : envelope ? 'sealed' : null
    return {
      configured: true,
      protection,
      osSealed: await envelopeOsSealed(envelope, rawHash),
      currentBackendOsSealed
    }
  }

  async function clear(): Promise<void> {
    cachedApiKey = null
    // Same lock as saves, so another process's save can't land between the two removals.
    await withCrossProcessSaveLock(getApiKeyPath(), getOrcaDir(), async () => {
      await rm(getApiKeyPath(), { force: true })
      await rm(getProvenancePath(), { force: true })
    })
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
