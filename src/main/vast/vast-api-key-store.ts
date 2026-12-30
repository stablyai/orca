// The user's Vast.ai API key, encrypted in ~/.orca on this computer; the renderer never reads it back.
import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'

const store = createEncryptedApiKeyFileStore({
  fileName: 'vast-api-key.enc',
  envelopePrefix: 'orca-vast-api-key:v1:',
  providerLabel: 'Vast.ai',
  logScope: 'vast'
})

export const saveVastApiKey = store.save
export const clearVastApiKey = store.clear
export const hasVastApiKey = store.has

/** The key, or null when none is saved; throws when it's saved but can't be decrypted. */
export const readVastApiKey = store.read
