import { saveOpenAiSpeechApiKey } from './openai-api-key-store'
import { saveGeminiSpeechApiKey } from './gemini-speech-api-key-store'
import {
  GEMINI_MODELS_URL,
  readGeminiErrorMessage,
  requestGemini,
  type GeminiResponse
} from './gemini-transcription-client'
import { OPENAI_TRANSCRIPTION_URL } from './cloud-transcription-target'
import {
  resolveOpenAiCompatibleSpeechProviderInput,
  saveOpenAiCompatibleSpeechProvider
} from './openai-compatible-speech-provider-store'
import type { OpenAiCompatibleSpeechProvider } from '../../shared/speech/speech-types'
import { openAiCompatibleTranscriptionUrl } from '../../shared/speech/openai-compatible-endpoint'
import {
  postOpenAiTranscription,
  readOpenAiErrorMessage,
  type OpenAiTranscriptionResponse
} from './openai-transcription-client'

const KEY_CHECK_TIMEOUT_MS = 10_000
const GEMINI_KEY_CHECK_MODEL = 'gemini-3.5-transcribe'

/** Refuses keys OpenAI rejects for transcription; offline or other failures still save, as before. */
export async function saveVerifiedOpenAiSpeechApiKey(apiKey: string): Promise<void> {
  const trimmed = apiKey.trim()
  if (trimmed) {
    await rejectUnauthorizedKey(OPENAI_TRANSCRIPTION_URL, trimmed, 'OpenAI')
  }
  await saveOpenAiSpeechApiKey(apiKey)
}

/** Same check against the provider's own endpoint, which also catches a wrong base URL. */
export async function saveVerifiedOpenAiCompatibleSpeechProvider(
  input: OpenAiCompatibleSpeechProvider
): Promise<void> {
  const provider = await resolveOpenAiCompatibleSpeechProviderInput(input)
  const url = openAiCompatibleTranscriptionUrl(provider.baseUrl)
  await rejectUnauthorizedKey(url, provider.apiKey, new URL(url).host)
  await saveOpenAiCompatibleSpeechProvider(provider)
}

/** Looks the transcription model up with the key; Google refuses a bad key with 400, 401 or 403. */
export async function saveVerifiedGeminiSpeechApiKey(apiKey: string): Promise<void> {
  const trimmed = apiKey.trim()
  if (trimmed) {
    await rejectUnauthorizedGeminiKey(trimmed)
  }
  await saveGeminiSpeechApiKey(apiKey)
}

async function rejectUnauthorizedGeminiKey(apiKey: string): Promise<void> {
  let response: Response
  try {
    response = await requestGemini(
      `${GEMINI_MODELS_URL}/${GEMINI_KEY_CHECK_MODEL}`,
      apiKey,
      AbortSignal.timeout(KEY_CHECK_TIMEOUT_MS)
    )
  } catch {
    return
  }
  if (![400, 401, 403].includes(response.status)) {
    void response.body?.cancel().catch(() => undefined)
    return
  }
  const data: GeminiResponse = await response.json().catch(() => ({}))
  throw new Error(readGeminiErrorMessage(data, apiKey) ?? 'Gemini rejected this API key.')
}

async function rejectUnauthorizedKey(url: string, apiKey: string, label: string): Promise<void> {
  let response: Response
  try {
    // An empty form is refused before any transcription, but only after the server checks the key.
    response = await postOpenAiTranscription(
      url,
      apiKey,
      new FormData(),
      AbortSignal.timeout(KEY_CHECK_TIMEOUT_MS)
    )
  } catch {
    return
  }
  if (response.status === 404 || response.status === 405) {
    void response.body?.cancel().catch(() => undefined)
    throw new Error(`${label} has no transcription endpoint at ${url}. Check the base URL.`)
  }
  if (response.status !== 401) {
    void response.body?.cancel().catch(() => undefined)
    return
  }
  const data: OpenAiTranscriptionResponse = await response.json().catch(() => ({}))
  const fallback = apiKey ? `${label} rejected this API key.` : `${label} needs an API key.`
  throw new Error(readOpenAiErrorMessage(data, apiKey) ?? fallback)
}
