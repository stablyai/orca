import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import {
  createCredentialFileEdits,
  type CredentialFileEdit
} from '../credentials/credential-file-edits'
import { inCredentialFileOrder, credentialFileExists } from '../credentials/credential-file-io'
import {
  liveElectronSyncEncryptionAvailable,
  sealElectronSyncSecretOrPlaintext,
  unsealElectronSyncSecret
} from '../credentials/electron-sync-secret-sealing'
import { readCredentialFileProtection } from '../credentials/credential-file-protection'
import {
  classifyUnenvelopedCredential,
  type SecretAtRestProtection
} from '../../shared/secure-storage/secret-at-rest-protection'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { ensureOrcaUserDir, orcaUserDir } from '../credentials/orca-user-directory'

type StoredOpenAiKey = {
  encryptedKeyBase64: string
}

const OPENAI_SPEECH_TOKEN_FILE = 'openai-speech-token.enc'
let cachedOpenAiSpeechApiKey: { path: string; raw: Buffer; value: string } | null = null

export function getOpenAiKeyPath(): string {
  return join(orcaUserDir(), OPENAI_SPEECH_TOKEN_FILE)
}

const openAiKeyEdits = createCredentialFileEdits(
  getOpenAiKeyPath,
  () => `${getOpenAiKeyPath()}.mutation`
)

export function beginOpenAiSpeechApiKeyEdit(): CredentialFileEdit {
  return openAiKeyEdits.begin(true)
}

async function readLegacyJsonStoredOpenAiKey(): Promise<StoredOpenAiKey | null> {
  const keyPath = getOpenAiKeyPath()
  if (!(await credentialFileExists(keyPath))) {
    return null
  }
  try {
    const parsed: Partial<StoredOpenAiKey> = JSON.parse(await readFile(keyPath, 'utf8'))
    if (typeof parsed.encryptedKeyBase64 !== 'string' || parsed.encryptedKeyBase64 === '') {
      return null
    }
    return { encryptedKeyBase64: parsed.encryptedKeyBase64 }
  } catch {
    return null
  }
}

export async function hasOpenAiSpeechApiKey(): Promise<boolean> {
  // Existence checks avoid macOS keychain prompts during startup/settings refresh.
  return inCredentialFileOrder(`${getOpenAiKeyPath()}.mutation`, () =>
    credentialFileExists(getOpenAiKeyPath())
  )
}

/** Check host decryption: orcad may not open a desktop safeStorage key even when its file exists. */
export async function canReadOpenAiSpeechApiKey(): Promise<boolean> {
  if (!(await hasOpenAiSpeechApiKey())) {
    return false
  }
  try {
    await readOpenAiSpeechApiKey()
    return true
  } catch {
    return false
  }
}

/** Stored protection, or null when no key exists. */
export async function getOpenAiSpeechApiKeyProtection(): Promise<SecretAtRestProtection | null> {
  return inCredentialFileOrder(`${getOpenAiKeyPath()}.mutation`, async () => {
    // The legacy JSON wrapper only ever held base64 ciphertext, so it is sealed by shape.
    if (await readLegacyJsonStoredOpenAiKey()) {
      return 'sealed'
    }
    return readCredentialFileProtection(getOpenAiKeyPath())
  })
}

export async function saveOpenAiSpeechApiKey(
  apiKey: string,
  liveAvailable?: boolean,
  options?: { edit?: CredentialFileEdit }
): Promise<void> {
  const edit = options?.edit ?? openAiKeyEdits.begin(true)
  return inCredentialFileOrder(`${getOpenAiKeyPath()}.mutation`, async () => {
    const trimmed = apiKey.trim()
    if (!trimmed) {
      throw new Error('OpenAI API key is required')
    }
    const available = liveAvailable ?? (await liveElectronSyncEncryptionAvailable())
    await ensureOrcaUserDir()
    const sealed = await sealElectronSyncSecretOrPlaintext(trimmed, undefined, available)
    if (sealed.kind === 'plaintext') {
      console.warn(
        '[speech] secret encryption unavailable — storing OpenAI speech key in plaintext'
      )
    }
    await edit.publish(sealed.payload)
    cachedOpenAiSpeechApiKey = { path: getOpenAiKeyPath(), raw: sealed.payload, value: trimmed }
  }).finally(edit.end)
}

export async function readOpenAiSpeechApiKey(): Promise<string> {
  return inCredentialFileOrder(`${getOpenAiKeyPath()}.mutation`, async () => {
    const keyPath = getOpenAiKeyPath()
    let raw: Buffer | undefined
    try {
      raw = await readFile(keyPath)
      if (cachedOpenAiSpeechApiKey?.path === keyPath && cachedOpenAiSpeechApiKey.raw.equals(raw)) {
        return cachedOpenAiSpeechApiKey.value
      }
      cachedOpenAiSpeechApiKey = null
      const available = await liveElectronSyncEncryptionAvailable()
      const legacyJson = await readLegacyJsonStoredOpenAiKey()
      const value = legacyJson
        ? await unsealElectronSyncSecret(Buffer.from(legacyJson.encryptedKeyBase64, 'base64'))
        : (available ?? getSecretStore().isEncryptionAvailable())
          ? await decryptOrLegacyPlaintext(raw)
          : plaintextOnly(raw)
      cachedOpenAiSpeechApiKey = { path: keyPath, raw, value }
      return value
    } catch (error) {
      cachedOpenAiSpeechApiKey = null
      if (raw === undefined && isDefinitiveAbsence(error)) {
        throw new Error('OpenAI API key is not configured')
      }
      throw new Error('OpenAI API key could not be decrypted')
    }
  })
}

// Without sealing, another store's ciphertext cannot be a usable key.
function plaintextOnly(raw: Buffer): string {
  if (classifyUnenvelopedCredential(raw) !== 'plaintext') {
    throw new Error('sealed by another secret store')
  }
  return raw.toString('utf8')
}

// Keys saved before sealing remain plaintext until migration or re-save.
async function decryptOrLegacyPlaintext(raw: Buffer): Promise<string> {
  try {
    return await unsealElectronSyncSecret(raw)
  } catch (error) {
    if (classifyUnenvelopedCredential(raw) === 'plaintext') {
      return raw.toString('utf8')
    }
    throw error
  }
}

export async function clearOpenAiSpeechApiKey(): Promise<void> {
  return openAiKeyEdits.remove(async () => {
    cachedOpenAiSpeechApiKey = null
    await rm(getOpenAiKeyPath(), { force: true })
  })
}
