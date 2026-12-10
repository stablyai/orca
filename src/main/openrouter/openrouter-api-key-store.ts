import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'

export const OPENROUTER_API_KEY_ENVELOPE_PREFIX = 'orca-openrouter-api-key:v1:'

const openRouterApiKeyStore = createEncryptedApiKeyFileStore({
  fileName: 'openrouter-api-key.enc',
  envelopePrefix: OPENROUTER_API_KEY_ENVELOPE_PREFIX,
  providerLabel: 'OpenRouter',
  logScope: 'openrouter'
})

export function openRouterApiKeyEnvelopeFile() {
  return openRouterApiKeyStore.envelopeFile()
}

export function hasSavedOpenRouterApiKey(): Promise<boolean> {
  return openRouterApiKeyStore.has()
}

export function getOpenRouterApiKeyProtection() {
  return openRouterApiKeyStore.protection()
}

export function hasOpenRouterEnvApiKey(): boolean {
  return Boolean(readOpenRouterEnvApiKey())
}

export function readOpenRouterEnvApiKey(): string | null {
  const value = process.env.OPENROUTER_API_KEY?.trim()
  return value && !/[\r\n]/.test(value) ? value : null
}

/** True when either a saved Orca key or OPENROUTER_API_KEY in the host environment is available. */
export async function hasOpenRouterApiKey(): Promise<boolean> {
  return (await hasSavedOpenRouterApiKey()) || hasOpenRouterEnvApiKey()
}

export async function saveOpenRouterApiKey(key: string): Promise<void> {
  const trimmed = key.trim()
  if (!trimmed) {
    throw new Error('OpenRouter API key is required')
  }
  if (/[\r\n]/.test(trimmed)) {
    throw new Error('OpenRouter API key must be a single line')
  }
  await openRouterApiKeyStore.save(trimmed)
}

export function readSavedOpenRouterApiKey(): Promise<string | null> {
  return openRouterApiKeyStore.read()
}

/** Saved Orca key takes priority over OPENROUTER_API_KEY; unreadable saved keys throw rather than falling back silently. */
export async function readOpenRouterApiKey(): Promise<{
  apiKey: string | null
  source: 'saved' | 'env' | null
}> {
  const saved = await readSavedOpenRouterApiKey()
  if (saved) {
    return { apiKey: saved, source: 'saved' }
  }
  const fromEnv = readOpenRouterEnvApiKey()
  return fromEnv ? { apiKey: fromEnv, source: 'env' } : { apiKey: null, source: null }
}

export function clearOpenRouterApiKey(): Promise<void> {
  return openRouterApiKeyStore.clear()
}
