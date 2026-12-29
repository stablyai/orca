import { postCloudTranscription, redactSpeechApiKey } from './cloud-transcription-request'
import { assertTeamAllowsCloudVoice } from './voice-team-policy'
import type { CloudTranscriptionTarget } from './cloud-transcription-target'
import { GROK_SPEECH_BASE_URL, grokTranscriptionUrl } from '#shared/speech/grok-speech-endpoint'

// https://docs.grok.com/developers/rest-api-reference/inference/speech-to-text
const MAX_KEYTERMS = 100
const MAX_KEYTERM_LENGTH = 50

// The two languages xAI names differently from Orca's dictation setting.
const GROK_LANGUAGE_CODES: Readonly<Record<string, string>> = { no: 'nb', tl: 'fil' }

export function buildGrokTranscriptionForm(
  model: string,
  wav: Blob,
  language: string | undefined,
  vocabulary: readonly string[]
): FormData {
  const form = new FormData()
  form.append('model', model)
  if (language) {
    form.append('language', GROK_LANGUAGE_CODES[language] ?? language)
    // Writes "$100" for "one hundred dollars"; xAI rejects it without a language.
    form.append('format', 'true')
  }
  const keyterms = vocabulary
    .map((term) => term.trim())
    .filter((term) => term !== '' && term.length <= MAX_KEYTERM_LENGTH)
  for (const term of keyterms.slice(0, MAX_KEYTERMS)) {
    form.append('keyterm', term)
  }
  // Last, because xAI can ignore fields sent after the file.
  form.append('file', wav, 'dictation.wav')
  return form
}

/** Refuses redirects, which could resend the audio over plain http. */
export function postToGrok(
  { url, apiKey }: CloudTranscriptionTarget,
  form: FormData,
  signal: AbortSignal
): Promise<Response> {
  return postCloudTranscription(url, apiKey, form, signal, 'error')
}

export async function transcribeWithGrok(
  target: CloudTranscriptionTarget,
  form: FormData,
  signal: AbortSignal
): Promise<string> {
  let response: Response
  let body: string
  try {
    response = await postToGrok(target, form, signal)
    body = await response.text()
  } catch (error) {
    if (signal.aborted) {
      throw error
    }
    assertTeamAllowsCloudVoice()
    throw new Error(
      `Could not reach ${new URL(target.url).host}. Check your internet connection and try again.`
    )
  }
  if (!response.ok) {
    throw new Error(grokFailureMessage(target, response.status, body))
  }
  const text = readField(parseJson(body), 'text')
  if (typeof text !== 'string') {
    throw new Error(`${target.label} transcription response did not include text`)
  }
  return text.trim()
}

/** xAI answers a wrong key with 401, or with 400 and a message about the key. */
export function isRejectedGrokKey(status: number, body: string): boolean {
  return status === 401 || (status === 400 && /\bapi key\b/i.test(body))
}

export function grokFailureMessage(
  { url, label, model, apiKey }: CloudTranscriptionTarget,
  status: number,
  body: string
): string {
  if (isRejectedGrokKey(status, body)) {
    return `${label} rejected the API key. Copy a current one from console.x.ai.`
  }
  const detail = readErrorDetail(body, apiKey)
  switch (status) {
    case 403:
      return `${label} refused the request: ${detail ?? 'the API key may be blocked or lack permission.'}`
    case 404:
      return url === grokTranscriptionUrl(GROK_SPEECH_BASE_URL)
        ? `${label} has no speech model named "${model}". Check the model name.`
        : `${label} has no speech model named "${model}", or nothing at ${new URL(url).pathname}.`
    case 429:
      return `${label} rate limit reached. Wait a moment and try again.`
    case 503:
      return `${label} speech-to-text is unavailable right now. Try again shortly.`
    default:
      return `${label} transcription failed: ${detail ?? `HTTP ${status}`}`
  }
}

// xAI documents no error body, so take the usual shapes and fall back to the status.
function readErrorDetail(body: string, apiKey: string): string | undefined {
  const data = parseJson(body)
  const error = readField(data, 'error')
  const message = [error, readField(error, 'message'), readField(data, 'message')].find(
    (value) => typeof value === 'string' && value.trim() !== ''
  )
  return typeof message === 'string' ? redactSpeechApiKey(message, apiKey) : undefined
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

function readField(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
}
