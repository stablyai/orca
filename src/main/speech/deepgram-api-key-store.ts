import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'
import { savedCredentialUnreadable } from '../credentials/saved-credential-readability'

const store = createEncryptedApiKeyFileStore({
  fileName: 'deepgram-speech-token.enc',
  envelopePrefix: 'orca-deepgram-speech:v1:',
  providerLabel: 'Deepgram',
  logScope: 'speech'
})

export const hasDeepgramSpeechApiKey = store.has
export const saveDeepgramSpeechApiKey = store.save
export const clearDeepgramSpeechApiKey = store.clear
export const getDeepgramSpeechApiKeyProtection = store.protection
export const deepgramSpeechApiKeyEnvelopeFile = store.envelopeFile

export async function readDeepgramSpeechApiKey(): Promise<string> {
  // The store answers null once another process (desktop vs orca serve) removes the file.
  const apiKey = await store.read()
  if (apiKey === null) {
    throw new Error('Deepgram API key is not configured')
  }
  return apiKey
}

/** Headless hosts may not open a desktop-sealed file; checks the disk quietly, since readiness is polled. */
export async function canReadDeepgramSpeechApiKey(): Promise<boolean> {
  return (
    (await store.has()) && (await savedCredentialUnreadable(store.envelopeFile())) === undefined
  )
}
