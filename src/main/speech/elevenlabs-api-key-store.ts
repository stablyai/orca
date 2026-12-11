import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'

export const elevenLabsSpeechKey = createEncryptedApiKeyFileStore({
  fileName: 'elevenlabs-speech-token.enc',
  envelopePrefix: 'orca-elevenlabs-speech:v1:',
  providerLabel: 'ElevenLabs',
  logScope: 'speech'
})
