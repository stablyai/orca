import type { GrokSpeechProvider } from '../../shared/speech/speech-types'
import {
  GROK_SPEECH_BASE_URL,
  GROK_SPEECH_MODEL,
  grokTranscriptionUrl
} from '../../shared/speech/grok-speech-endpoint'
import { createSpeechProviderFileStore } from './speech-provider-file-store'

const store = createSpeechProviderFileStore({
  fileName: 'grok-speech-provider.enc',
  envelopePrefix: 'orca-grok-speech:v1:',
  providerLabel: 'Grok speech-to-text',
  transcriptionUrl: grokTranscriptionUrl
})

export const hasGrokSpeechProvider = store.has
export const clearGrokSpeechProvider = store.clear
export const grokSpeechProviderEnvelopeFile = store.envelopeFile
export const readGrokSpeechProvider = store.read
export const canReadGrokSpeechProvider = store.canRead
export const summarizeGrokSpeechProvider = store.summarize
export const saveGrokSpeechProvider = store.save

/** Blank base URL and model mean xAI's own; xAI always needs a key. */
export async function resolveGrokSpeechProviderInput(
  input: GrokSpeechProvider
): Promise<GrokSpeechProvider> {
  const provider = await store.resolveInput({
    baseUrl: input.baseUrl.trim() || GROK_SPEECH_BASE_URL,
    model: input.model.trim() || GROK_SPEECH_MODEL,
    apiKey: input.apiKey
  })
  if (!provider.apiKey) {
    throw new Error('Enter your xAI API key')
  }
  // fetch refuses other characters in a header, and its error would echo the key.
  if (!/^[\x21-\x7e]+$/.test(provider.apiKey)) {
    throw new Error('This API key has characters that cannot be sent. Copy it again.')
  }
  return provider
}
