import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'
import { savedCredentialUnreadable } from '../credentials/saved-credential-readability'

const store = createEncryptedApiKeyFileStore({
  fileName: 'gemini-speech-api-key.enc',
  envelopePrefix: 'orca-gemini-speech:v1:',
  providerLabel: 'Gemini speech',
  logScope: 'speech'
})

export const hasGeminiSpeechApiKey = store.has
export const getGeminiSpeechApiKeyProtection = store.protection
export const clearGeminiSpeechApiKey = store.clear
export const geminiSpeechApiKeyEnvelopeFile = store.envelopeFile

export async function saveGeminiSpeechApiKey(apiKey: string): Promise<void> {
  const trimmed = apiKey.trim()
  if (!trimmed) {
    throw new Error('Gemini API key is required')
  }
  await store.save(trimmed)
}

export async function readGeminiSpeechApiKey(): Promise<string> {
  // The store caches what it read; another process (desktop vs orca serve) may have removed the file since.
  const apiKey = (await store.has()) ? await store.read() : null
  if (!apiKey) {
    throw new Error('Gemini API key is not configured')
  }
  return apiKey
}

/** Headless hosts may not open a desktop-sealed file; checks the disk quietly, since readiness is polled. */
export async function canReadGeminiSpeechApiKey(): Promise<boolean> {
  return (
    (await store.has()) && (await savedCredentialUnreadable(store.envelopeFile())) === undefined
  )
}
