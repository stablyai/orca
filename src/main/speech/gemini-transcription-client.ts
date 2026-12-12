import { getMainHttpClient } from '../network/http-client'
import type { CloudTranscriptionTarget } from './cloud-transcription-target'
import { encodePcm16Wav } from './cloud-transcription-wav'
import { CLOUD_TRANSCRIPTION_SAMPLE_RATE } from '../../shared/speech/dictation/dictation-finish-deadlines'

export const GEMINI_MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models'

// Google refuses the whole request past this many terms, so a bigger dictionary sends its first ones.
const MAX_GEMINI_CUSTOM_VOCABULARY = 1000

export type GeminiResponse = {
  candidates?: {
    content?: { parts?: { text?: unknown }[] }
    finishReason?: unknown
  }[]
  promptFeedback?: { blockReason?: unknown }
  error?: { message?: unknown }
}

/** The one request both transcription and the key check send; the main HTTP client follows the app's proxy. */
export function requestGemini(
  url: string,
  apiKey: string,
  signal: AbortSignal,
  body?: string
): Promise<Response> {
  return getMainHttpClient().fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    // Key auth only: keep Google's cookies out of the shared desktop session.
    credentials: 'omit',
    signal,
    // A header, not ?key=, keeps the key out of URLs that proxies and errors can echo.
    headers:
      body === undefined
        ? { 'x-goog-api-key': apiKey }
        : { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
    body
  })
}

function geminiTranscriptionRequest(
  chunks: Float32Array[],
  language: string | undefined,
  vocabulary: readonly string[]
): object {
  // Without a hint the model detects the language itself.
  const config = {
    ...(language ? { languageCodes: [language] } : {}),
    ...(vocabulary.length > 0
      ? { customVocabulary: vocabulary.slice(0, MAX_GEMINI_CUSTOM_VOCABULARY) }
      : {})
  }
  return {
    contents: [
      {
        parts: [
          {
            // A 10-minute 16 kHz WAV is about 26 MB in base64, well under the 100 MB inline cap.
            inlineData: {
              mimeType: 'audio/wav',
              data: encodePcm16Wav(chunks, CLOUD_TRANSCRIPTION_SAMPLE_RATE).toString('base64')
            }
          }
        ]
      }
    ],
    ...(Object.keys(config).length > 0
      ? { generationConfig: { audioTranscriptionConfig: config } }
      : {})
  }
}

export function readGeminiErrorMessage(data: GeminiResponse, apiKey: string): string | undefined {
  if (typeof data.error?.message !== 'string') {
    return undefined
  }
  const message = (
    apiKey.length >= 8 ? data.error.message.split(apiKey).join('[redacted]') : data.error.message
  )
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '[redacted]')
    .trim()
  return message || undefined
}

function readGeminiTranscript(data: GeminiResponse, label: string): string {
  const candidate = data.candidates?.[0]
  const parts = candidate?.content?.parts
  const finished = candidate?.finishReason === 'STOP'
  // Only a STOP finish is a whole transcript; silence ends the same way with no parts.
  if (Array.isArray(parts) && (finished || candidate?.finishReason === undefined)) {
    return parts
      .map((part) => (typeof part.text === 'string' ? part.text : ''))
      .join('')
      .trim()
  }
  if (finished) {
    return ''
  }
  // A cut-off (MAX_TOKENS) or refused answer must not land as if it were complete.
  const reason = candidate?.finishReason ?? data.promptFeedback?.blockReason
  throw new Error(
    typeof reason === 'string'
      ? `${label} returned no transcript (${reason})`
      : `${label} transcription response did not include text`
  )
}

export async function transcribeWithGemini(
  target: CloudTranscriptionTarget,
  chunks: Float32Array[],
  language: string | undefined,
  vocabulary: readonly string[],
  signal: AbortSignal
): Promise<string> {
  const response = await requestGemini(
    target.url,
    target.apiKey,
    signal,
    JSON.stringify(geminiTranscriptionRequest(chunks, language, vocabulary))
  )
  const data: GeminiResponse = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = readGeminiErrorMessage(data, target.apiKey) ?? response.statusText
    throw new Error(`${target.label} transcription failed: ${error}`)
  }
  return readGeminiTranscript(data, target.label)
}
