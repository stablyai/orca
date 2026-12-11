import { saveOpenAiSpeechApiKey } from './openai-api-key-store'
import { elevenLabsSpeechKey } from './elevenlabs-api-key-store'
import {
  ELEVENLABS_SCRIBE_MODEL,
  ELEVENLABS_TRANSCRIPTION_URL,
  OPENAI_TRANSCRIPTION_URL,
  type CloudTranscriptionTarget
} from './cloud-transcription-target'
import {
  resolveOpenAiCompatibleSpeechProviderInput,
  saveOpenAiCompatibleSpeechProvider
} from './openai-compatible-speech-provider-store'
import type { OpenAiCompatibleSpeechProvider } from '../../shared/speech/speech-types'
import { openAiCompatibleTranscriptionUrl } from '../../shared/speech/openai-compatible-endpoint'
import {
  postCloudTranscription,
  readTranscriptionErrorMessage,
  type CloudTranscriptionResponse
} from './cloud-transcription-client'

const KEY_CHECK_TIMEOUT_MS = 10_000

/** Refuses keys OpenAI rejects for transcription; offline or other failures still save, as before. */
export async function saveVerifiedOpenAiSpeechApiKey(apiKey: string): Promise<void> {
  const trimmed = apiKey.trim()
  if (trimmed) {
    await rejectUnauthorizedKey({
      format: 'openai',
      url: OPENAI_TRANSCRIPTION_URL,
      apiKey: trimmed,
      label: 'OpenAI'
    })
  }
  await saveOpenAiSpeechApiKey(apiKey)
}

/** Use the transcription endpoint so a key restricted to Speech to Text can be saved. */
export async function saveVerifiedElevenLabsSpeechApiKey(apiKey: string): Promise<void> {
  const trimmed = apiKey.trim()
  if (trimmed) {
    await rejectUnauthorizedKey({
      format: 'elevenlabs',
      url: ELEVENLABS_TRANSCRIPTION_URL,
      apiKey: trimmed,
      label: 'ElevenLabs'
    })
  }
  await elevenLabsSpeechKey.save(trimmed)
}

/** Same check against the provider's own endpoint, which also catches a wrong base URL. */
export async function saveVerifiedOpenAiCompatibleSpeechProvider(
  input: OpenAiCompatibleSpeechProvider
): Promise<void> {
  const provider = await resolveOpenAiCompatibleSpeechProviderInput(input)
  const url = openAiCompatibleTranscriptionUrl(provider.baseUrl)
  await rejectUnauthorizedKey({
    format: 'openai',
    url,
    apiKey: provider.apiKey,
    label: new URL(url).host
  })
  await saveOpenAiCompatibleSpeechProvider(provider)
}

async function rejectUnauthorizedKey(
  target: Omit<CloudTranscriptionTarget, 'model'>
): Promise<void> {
  const { url, apiKey, label } = target
  let response: Response
  try {
    const form = new FormData()
    // Scribe validates model_id before authentication. Omitting the file keeps this check unbilled.
    if (target.format === 'elevenlabs') {
      form.append('model_id', ELEVENLABS_SCRIBE_MODEL)
    }
    response = await postCloudTranscription(target, form, AbortSignal.timeout(KEY_CHECK_TIMEOUT_MS))
  } catch {
    return
  }
  if (response.status === 404 || response.status === 405) {
    void response.body?.cancel().catch(() => undefined)
    throw new Error(`${label} has no transcription endpoint at ${url}. Check the base URL.`)
  }
  if (response.status !== 401 && !(target.format === 'elevenlabs' && response.status === 403)) {
    void response.body?.cancel().catch(() => undefined)
    return
  }
  const data: CloudTranscriptionResponse = await response.json().catch(() => ({}))
  const fallback = apiKey ? `${label} rejected this API key.` : `${label} needs an API key.`
  throw new Error(readTranscriptionErrorMessage(data, apiKey) ?? fallback)
}
