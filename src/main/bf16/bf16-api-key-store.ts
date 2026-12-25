import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'

export const BF16_API_KEY_ENVELOPE_PREFIX = 'orca-bf16-api-key:v1:'

const bf16ApiKeyStore = createEncryptedApiKeyFileStore({
  fileName: 'bf16-api-key.enc',
  envelopePrefix: BF16_API_KEY_ENVELOPE_PREFIX,
  providerLabel: 'bf16.ai',
  logScope: 'bf16'
})

export function bf16ApiKeyEnvelopeFile() {
  return bf16ApiKeyStore.envelopeFile()
}

export function hasSavedBf16ApiKey(): Promise<boolean> {
  return bf16ApiKeyStore.has()
}

export function getBf16ApiKeyProtection() {
  return bf16ApiKeyStore.protection()
}

export function hasBf16EnvApiKey(): boolean {
  return Boolean(readBf16EnvApiKey())
}

export function readBf16EnvApiKey(): string | null {
  const value = process.env.BF16_API_KEY?.trim()
  return value && !/[\r\n]/.test(value) ? value : null
}

/** True when either a saved Orca key or BF16_API_KEY in the host environment is available. */
export async function hasBf16ApiKey(): Promise<boolean> {
  return (await hasSavedBf16ApiKey()) || hasBf16EnvApiKey()
}

export async function saveBf16ApiKey(key: string): Promise<void> {
  const trimmed = key.trim()
  if (!trimmed) {
    throw new Error('bf16.ai API key is required')
  }
  if (/[\r\n]/.test(trimmed)) {
    throw new Error('bf16.ai API key must be a single line')
  }
  await bf16ApiKeyStore.save(trimmed)
}

export function readSavedBf16ApiKey(): Promise<string | null> {
  return bf16ApiKeyStore.read()
}

/** Saved Orca key takes priority over BF16_API_KEY; unreadable saved keys throw rather than falling back silently. */
export async function readBf16ApiKey(): Promise<{
  apiKey: string | null
  source: 'saved' | 'env' | null
}> {
  const saved = await readSavedBf16ApiKey()
  if (saved) {
    return { apiKey: saved, source: 'saved' }
  }
  const fromEnv = readBf16EnvApiKey()
  return fromEnv ? { apiKey: fromEnv, source: 'env' } : { apiKey: null, source: null }
}

export function clearBf16ApiKey(): Promise<void> {
  return bf16ApiKeyStore.clear()
}
