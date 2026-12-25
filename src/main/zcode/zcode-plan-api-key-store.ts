import {
  inCredentialFileOrder,
  credentialFileExists,
  hardenCredentialFile,
  writeCredentialEnvelope as writeSecureFile
} from '../credentials/credential-file-io'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { readFile, rm } from 'node:fs/promises'
import type { SecretAtRestProtection } from '../../shared/secure-storage/secret-at-rest-protection'
import {
  API_KEY_ENVELOPE_PREFIX,
  decodeZcodePlanApiKeyEnvelope,
  encodeZcodePlanApiKeyEnvelope,
  getZcodePlanApiKeyPath,
  openZcodePlanApiKeyEnvelope,
  readLegacyZcodePlanApiKeyEnvelope,
  readZcodePlanApiKeyDecodedEnvelope,
  sealZcodePlanApiKey,
  zcodePlanApiKeyEnvelopeProtection
} from './zcode-plan-api-key-envelope'
import { hasZcodePlans } from './zcode-plan-list-store'

export {
  API_KEY_ENVELOPE_PREFIX,
  getZcodePlanApiKeyPath,
  openZcodePlanApiKeyEnvelope,
  readLegacyZcodePlanApiKeyEnvelope,
  sealZcodePlanApiKey,
  zcodePlanApiKeyEnvelopeProtection
}

let cachedZcodePlanApiKey: string | null = null

export async function hasZcodePlanApiKey(): Promise<boolean> {
  return hasZcodePlans()
}

export async function getZcodePlanApiKeyProtection(): Promise<SecretAtRestProtection | null> {
  return inCredentialFileOrder(`${getZcodePlanApiKeyPath()}.mutation`, async () => {
    const keyPath = getZcodePlanApiKeyPath()
    if (!(await credentialFileExists(keyPath))) {
      return null
    }
    try {
      const envelope = decodeZcodePlanApiKeyEnvelope(await readFile(keyPath))
      return envelope.kind === 'plaintext' ? 'plaintext' : 'sealed'
    } catch {
      return null
    }
  })
}

async function rollbackPlaintextEnvelope(
  keyPath: string,
  attemptedEnvelope: string,
  previousEnvelope: Buffer | null
): Promise<void> {
  const attempted = Buffer.from(attemptedEnvelope, 'utf8')
  try {
    if (!(await readFile(keyPath)).equals(attempted)) {
      return
    }
    if (previousEnvelope) {
      try {
        await writeSecureFile(keyPath, previousEnvelope.toString('utf8'), {
          shouldPublish: async () => (await readFile(keyPath)).equals(attempted)
        })
      } catch {
        // A failed restore may already have published the previous envelope.
      }
    }
    const currentEnvelope = await readFile(keyPath)
    if (
      currentEnvelope.equals(attempted) &&
      (!previousEnvelope || !currentEnvelope.equals(previousEnvelope))
    ) {
      await rm(keyPath, { force: true })
    }
  } catch {
    // Unreadable current bytes do not establish ownership of the rejected write.
  }
}

export async function saveZcodePlanApiKey(key: string): Promise<void> {
  return inCredentialFileOrder(`${getZcodePlanApiKeyPath()}.mutation`, async () => {
    const trimmed = key.trim()
    if (!trimmed) {
      throw new Error('GLM Coding Plan API key is required')
    }
    if (/[\r\n]/.test(trimmed)) {
      throw new Error('GLM Coding Plan API key must be a single line')
    }
    if (getSecretStore().isEncryptionAvailable()) {
      await writeSecureFile(
        getZcodePlanApiKeyPath(),
        encodeZcodePlanApiKeyEnvelope('encrypted', getSecretStore().encryptString(trimmed))
      )
      cachedZcodePlanApiKey = trimmed
      return
    }
    console.warn(
      '[zcode] safeStorage encryption unavailable — storing GLM Coding Plan API key in plaintext'
    )
    const keyPath = getZcodePlanApiKeyPath()
    let previousEnvelope: Buffer | null = null
    if (await credentialFileExists(keyPath)) {
      try {
        previousEnvelope = await readFile(keyPath)
      } catch {
        previousEnvelope = null
      }
    }
    const attemptedEnvelope = encodeZcodePlanApiKeyEnvelope(
      'plaintext',
      Buffer.from(trimmed, 'utf8')
    )
    const wroteRestricted = await writeSecureFile(keyPath, attemptedEnvelope)
    if (!wroteRestricted) {
      await rollbackPlaintextEnvelope(keyPath, attemptedEnvelope, previousEnvelope)
      throw new Error('GLM Coding Plan API key could not be stored securely on this device')
    }
    cachedZcodePlanApiKey = trimmed
  })
}

export async function readZcodePlanApiKey(): Promise<string | null> {
  return inCredentialFileOrder(`${getZcodePlanApiKeyPath()}.mutation`, async () => {
    if (cachedZcodePlanApiKey !== null) {
      return cachedZcodePlanApiKey
    }
    const keyPath = getZcodePlanApiKeyPath()
    if (!(await credentialFileExists(keyPath))) {
      return null
    }
    try {
      await hardenCredentialFile(keyPath)
    } catch (error) {
      console.warn('[zcode] Failed to harden GLM Coding Plan API key file while reading', error)
    }
    try {
      const raw = await readFile(keyPath)
      const envelope = decodeZcodePlanApiKeyEnvelope(raw)
      cachedZcodePlanApiKey = readZcodePlanApiKeyDecodedEnvelope(envelope)
      return cachedZcodePlanApiKey
    } catch (error) {
      console.error('[zcode] failed to decode/decrypt GLM Coding Plan API key', error)
      throw new Error('GLM Coding Plan API key could not be decrypted')
    }
  })
}

export async function clearZcodePlanApiKey(): Promise<void> {
  return inCredentialFileOrder(`${getZcodePlanApiKeyPath()}.mutation`, async () => {
    cachedZcodePlanApiKey = null
    await rm(getZcodePlanApiKeyPath(), { force: true })
  })
}
