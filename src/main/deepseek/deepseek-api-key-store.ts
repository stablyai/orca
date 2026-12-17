import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'
import { readDshDeepSeekApiKey, syncDshDeepSeekApiKey } from './dsh-credentials-file'

export const DEEPSEEK_API_KEY_ENVELOPE_PREFIX = 'orca-deepseek-api-key:v1:'

const deepSeekApiKeyStore = createEncryptedApiKeyFileStore({
  fileName: 'deepseek-api-key.enc',
  envelopePrefix: DEEPSEEK_API_KEY_ENVELOPE_PREFIX,
  providerLabel: 'DeepSeek',
  logScope: 'deepseek'
})

export function deepSeekApiKeyEnvelopeFile() {
  return deepSeekApiKeyStore.envelopeFile()
}

export function hasSavedDeepSeekApiKey(): Promise<boolean> {
  return deepSeekApiKeyStore.has()
}

export function getDeepSeekApiKeyProtection() {
  return deepSeekApiKeyStore.protection()
}

export function hasDeepSeekEnvApiKey(): boolean {
  return Boolean(readDeepSeekEnvApiKey())
}

export function readDeepSeekEnvApiKey(): string | null {
  const value = process.env.DEEPSEEK_API_KEY?.trim()
  return value && !/[\r\n]/.test(value) ? value : null
}

/** True when a saved Orca key, DSH `.credentials.yaml`, or DEEPSEEK_API_KEY env is available. */
export async function hasDeepSeekApiKey(): Promise<boolean> {
  return (
    (await hasSavedDeepSeekApiKey()) ||
    Boolean(await readDshDeepSeekApiKey()) ||
    hasDeepSeekEnvApiKey()
  )
}

export async function saveDeepSeekApiKey(key: string): Promise<void> {
  const trimmed = key.trim()
  if (!trimmed) {
    throw new Error('DeepSeek API key is required')
  }
  if (/[\r\n]/.test(trimmed)) {
    throw new Error('DeepSeek API key must be a single line')
  }
  await deepSeekApiKeyStore.save(trimmed)
  await syncDshDeepSeekApiKey(trimmed)
}

export function readSavedDeepSeekApiKey(): Promise<string | null> {
  return deepSeekApiKeyStore.read()
}

/** Saved Orca key takes priority over DSH `.credentials.yaml` and DEEPSEEK_API_KEY; unreadable saved keys throw rather than falling back silently. */
export async function readDeepSeekApiKey(): Promise<{
  apiKey: string | null
  source: 'saved' | 'env' | null
}> {
  const saved = await readSavedDeepSeekApiKey()
  if (saved) {
    return { apiKey: saved, source: 'saved' }
  }
  const fromDsh = await readDshDeepSeekApiKey()
  if (fromDsh) {
    return { apiKey: fromDsh, source: 'saved' }
  }
  const fromEnv = readDeepSeekEnvApiKey()
  return fromEnv ? { apiKey: fromEnv, source: 'env' } : { apiKey: null, source: null }
}

export async function clearDeepSeekApiKey(): Promise<void> {
  await deepSeekApiKeyStore.clear()
  await syncDshDeepSeekApiKey(null)
}
