import { openAiCompatibleTranscriptionUrl } from '../../shared/speech/openai-compatible-endpoint'
import { createSpeechProviderFileStore } from './speech-provider-file-store'

const store = createSpeechProviderFileStore({
  fileName: 'openai-compatible-speech-provider.enc',
  envelopePrefix: 'orca-openai-compatible-speech:v1:',
  providerLabel: 'OpenAI-compatible speech provider',
  transcriptionUrl: openAiCompatibleTranscriptionUrl
})

export const hasOpenAiCompatibleSpeechProvider = store.has
export const clearOpenAiCompatibleSpeechProvider = store.clear
export const openAiCompatibleSpeechProviderEnvelopeFile = store.envelopeFile
export const readOpenAiCompatibleSpeechProvider = store.read
export const canReadOpenAiCompatibleSpeechProvider = store.canRead
export const summarizeOpenAiCompatibleSpeechProvider = store.summarize
export const resolveOpenAiCompatibleSpeechProviderInput = store.resolveInput
export const saveOpenAiCompatibleSpeechProvider = store.save
