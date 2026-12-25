import type { GrokSpeechProvider, SpeechModelProvider } from '../../shared/speech/speech-types'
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
import {
  canReadGrokSpeechProvider,
  hasGrokSpeechProvider,
  readGrokSpeechProvider
} from './grok-speech-provider-store'
import { assertTeamAllowsCloudVoice } from './voice-team-policy'
import { openAiCompatibleTranscriptionUrl } from '../../shared/speech/openai-compatible-endpoint'
import {
  GROK_SPEECH_BASE_URL,
  grokTranscriptionUrl
} from '../../shared/speech/grok-speech-endpoint'

export const OPENAI_TRANSCRIPTION_URL = 'https://api.openai.com/v1/audio/transcriptions'

const OPENAI_TRANSCRIPTION_MODEL_BY_ID: Record<string, string> = {
  'openai-gpt-transcribe': 'gpt-transcribe'
}

export type CloudTranscriptionTarget = {
  url: string
  model: string
  /** Empty when the server takes no key. */
  apiKey: string
  /** Names the service in errors. */
  label: string
  /** Only built-in OpenAI gpt-transcribe targets accept `keywords[]`; compatible servers keep their existing form. */
  supportsKeywords?: boolean
  /** xAI's own form fields and errors, in place of OpenAI's. */
  api?: 'grok'
}

export async function hasCloudSpeechCredentials(provider: SpeechModelProvider): Promise<boolean> {
  if (provider === 'grok') {
    return hasGrokSpeechProvider()
  }
  return provider === 'openai-compatible'
    ? await hasOpenAiCompatibleSpeechProvider()
    : await hasOpenAiSpeechApiKey()
}

/** Headless hosts can't raise keychain prompts, so their readiness verifies decryption. */
export async function canReadCloudSpeechCredentials(
  provider: SpeechModelProvider
): Promise<boolean> {
  if (provider === 'grok') {
    return canReadGrokSpeechProvider()
  }
  return provider === 'openai-compatible'
    ? await canReadOpenAiCompatibleSpeechProvider()
    : await canReadOpenAiSpeechApiKey()
}

export function grokTranscriptionTarget(provider: GrokSpeechProvider): CloudTranscriptionTarget {
  const url = grokTranscriptionUrl(provider.baseUrl)
  const { host } = new URL(url)
  return {
    url,
    model: provider.model,
    apiKey: provider.apiKey,
    label: host === new URL(GROK_SPEECH_BASE_URL).host ? 'xAI' : host,
    api: 'grok'
  }
}

/** Reads the key (and a base URL set in Settings) only when audio is ready to upload. */
export async function resolveCloudTranscriptionTarget(
  modelId: string
): Promise<CloudTranscriptionTarget> {
  // The team can turn cloud voice off mid-recording; nothing uploads after that.
  assertTeamAllowsCloudVoice()
  const catalogProvider = getCatalogModel(modelId)?.provider
  if (catalogProvider === 'grok') {
    const provider = await readGrokSpeechProvider()
    if (!provider) {
      throw new Error('Grok speech-to-text is not set up')
    }
    return grokTranscriptionTarget(provider)
  }
  if (catalogProvider === 'openai-compatible') {
    const provider = await readOpenAiCompatibleSpeechProvider()
    if (!provider) {
      throw new Error('The OpenAI-compatible speech provider is not set up')
    }
    const url = openAiCompatibleTranscriptionUrl(provider.baseUrl)
    return { url, model: provider.model, apiKey: provider.apiKey, label: new URL(url).host }
  }
  // Settings load already moves retired ids; this catches a caller still holding one.
  const model = OPENAI_TRANSCRIPTION_MODEL_BY_ID[replaceRetiredSpeechModelId(modelId)]
  if (!model) {
    throw new Error(`Unknown OpenAI transcription model: ${modelId}`)
  }
  return {
    url: OPENAI_TRANSCRIPTION_URL,
    model,
    apiKey: await readOpenAiSpeechApiKey(),
    label: 'OpenAI',
    supportsKeywords: /^gpt-(live-)?transcribe/.test(model)
  }
}
