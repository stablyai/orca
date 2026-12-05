import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'

const store = createEncryptedApiKeyFileStore({
  fileName: 'shortcut-api-token.enc',
  envelopePrefix: 'orca-shortcut-api-token:v1:',
  providerLabel: 'Shortcut',
  logScope: 'shortcut'
})

export const hasShortcutApiToken = store.has
export const saveShortcutApiToken = store.save
export const readShortcutApiToken = store.read
export const clearShortcutApiToken = store.clear
