import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'
import { savedCredentialUnreadable } from '../credentials/saved-credential-readability'

const store = createEncryptedApiKeyFileStore({
  fileName: 'soniox-speech-token.enc',
  envelopePrefix: 'orca-soniox-speech-api-key:v1:',
  providerLabel: 'Soniox',
  logScope: 'speech'
})

export const hasSonioxSpeechApiKey = store.has
export const getSonioxSpeechApiKeyProtection = store.protection
export const saveSonioxSpeechApiKey = store.save
export const clearSonioxSpeechApiKey = store.clear
export const sonioxSpeechApiKeyEnvelopeFile = store.envelopeFile

/** Headless hosts may not open a desktop-sealed file; checks the disk quietly, since readiness is polled. */
export async function canReadSonioxSpeechApiKey(): Promise<boolean> {
  return (
    (await store.has()) && (await savedCredentialUnreadable(store.envelopeFile())) === undefined
  )
}

export async function readSonioxSpeechApiKey(): Promise<string> {
  const apiKey = (await store.has()) ? await store.read() : null
  if (!apiKey) {
    throw new Error('Soniox API key is not configured')
  }
  return apiKey
}
