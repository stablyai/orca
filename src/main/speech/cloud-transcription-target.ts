import type { SpeechModelProvider } from '../../shared/speech/speech-types'
import { getCatalogModel, replaceRetiredSpeechModelId } from './model-catalog'
import {
  canReadOpenAiSpeechApiKey,
  hasOpenAiSpeechApiKey,
  readOpenAiSpeechApiKey
} from './openai-api-key-store'
import {
  canReadOpenAiCompatibleSpeechProvider,
  hasOpenAiCompatibleSpeechProvider,
  readOpenAiCompatibleSpeechProvider
} from './openai-compatible-speech-provider-store'
import { openAiCompatibleTranscriptionUrl } from '../../shared/speech/openai-compatible-endpoint'
import {
  canReadGeminiSpeechApiKey,
  hasGeminiSpeechApiKey,
  readGeminiSpeechApiKey
} from './gemini-speech-api-key-store'
import { GEMINI_MODELS_URL } from './gemini-transcription-client'

export const OPENAI_TRANSCRIPTION_URL = 'https://api.openai.com/v1/audio/transcriptions'

const OPENAI_TRANSCRIPTION_MODEL_BY_ID: Record<string, string> = {
  'openai-gpt-transcribe': 'gpt-transcribe'
}

export type CloudTranscriptionTarget = {
  /** Gemini takes JSON with inline audio; everyone else takes an OpenAI-style multipart upload. */
  protocol: 'openai' | 'gemini'
  url: string
  model: string
  /** Empty when the server takes no key. */
  apiKey: string
  /** Names the service in errors. */
  label: string
  /** Only built-in OpenAI gpt-transcribe targets accept `keywords[]`; compatible servers keep their existing form. */
  supportsKeywords?: boolean
}

export async function hasCloudSpeechCredentials(provider: SpeechModelProvider): Promise<boolean> {
  if (provider === 'gemini') {
    return await hasGeminiSpeechApiKey()
  }
  return provider === 'openai-compatible'
    ? await hasOpenAiCompatibleSpeechProvider()
    : await hasOpenAiSpeechApiKey()
}

/** Headless hosts can't raise keychain prompts, so their readiness verifies decryption. */
export async function canReadCloudSpeechCredentials(
  provider: SpeechModelProvider
): Promise<boolean> {
  if (provider === 'gemini') {
    return await canReadGeminiSpeechApiKey()
  }
  return provider === 'openai-compatible'
    ? await canReadOpenAiCompatibleSpeechProvider()
    : await canReadOpenAiSpeechApiKey()
}

/** Reads the key (and the compatible provider's URL) only when audio is ready to upload. */
export async function resolveCloudTranscriptionTarget(
  modelId: string
): Promise<CloudTranscriptionTarget> {
  const provider = getCatalogModel(modelId)?.provider
  if (provider === 'gemini') {
    // Gemini catalog ids are the API's own model codes.
    return {
      protocol: 'gemini',
      url: `${GEMINI_MODELS_URL}/${modelId}:generateContent`,
      model: modelId,
      apiKey: await readGeminiSpeechApiKey(),
      label: 'Gemini'
    }
  }
  if (provider === 'openai-compatible') {
    const compatible = await readOpenAiCompatibleSpeechProvider()
    if (!compatible) {
      throw new Error('The OpenAI-compatible speech provider is not set up')
    }
    const url = openAiCompatibleTranscriptionUrl(compatible.baseUrl)
    return {
      protocol: 'openai',
      url,
      model: compatible.model,
      apiKey: compatible.apiKey,
      label: new URL(url).host
    }
  }
  // Settings load already moves retired ids; this catches a caller still holding one.
  const model = OPENAI_TRANSCRIPTION_MODEL_BY_ID[replaceRetiredSpeechModelId(modelId)]
  if (!model) {
    throw new Error(`Unknown OpenAI transcription model: ${modelId}`)
  }
  return {
    protocol: 'openai',
    url: OPENAI_TRANSCRIPTION_URL,
    model,
    apiKey: await readOpenAiSpeechApiKey(),
    label: 'OpenAI',
    supportsKeywords: /^gpt-(live-)?transcribe/.test(model)
  }
}
