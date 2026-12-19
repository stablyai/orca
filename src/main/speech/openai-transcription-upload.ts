import { getMainHttpClient } from '../network/http-client'
import type { CloudTranscriptionTarget } from './cloud-transcription-target'
import { CLOUD_TRANSCRIPTION_SAMPLE_RATE } from '../../shared/speech/dictation/dictation-finish-deadlines'

export type OpenAiTranscriptionResponse = {
  text?: unknown
  error?: {
    message?: unknown
  }
}

export function sanitizeOpenAiTranscriptionErrorMessage(message: string, apiKey = ''): string {
  if (/incorrect api key provided:/i.test(message)) {
    return 'Incorrect OpenAI API key provided.'
  }

  // Other providers' keys have other shapes, so also redact the exact key sent (unless it's a placeholder like "x").
  const sanitized = (apiKey.length >= 8 ? message.split(apiKey).join('[redacted]') : message)
    .replace(/\bsk-[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .trim()

  return sanitized || 'Transcription request failed'
}

function writePcm16Samples(view: DataView, samples: Float32Array, offset: number): void {
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    const value = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff
    view.setInt16(offset + i * 2, Math.round(value), true)
  }
}

function encodePcm16Wav(chunks: Float32Array[], sampleRate: number): Buffer<ArrayBuffer> {
  const dataBytes = chunks.reduce((sum, chunk) => sum + chunk.length, 0) * 2
  const buffer = Buffer.alloc(44 + dataBytes)

  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataBytes, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataBytes, 40)

  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  let offset = 44
  for (const samples of chunks) {
    writePcm16Samples(view, samples, offset)
    offset += samples.length * 2
  }

  return buffer
}

/** The one request both transcription and the key check send; the main HTTP client follows the app's proxy. */
export function postOpenAiTranscription(
  url: string,
  apiKey: string,
  form: FormData,
  signal: AbortSignal,
  extraHeaders?: Record<string, string>
): Promise<Response> {
  return getMainHttpClient().fetch(url, {
    method: 'POST',
    // Bearer auth only: keep the provider's cookies out of the shared desktop session.
    credentials: 'omit',
    signal,
    // Local servers that take no key get no Authorization header.
    headers: {
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      ...extraHeaders
    },
    body: form
  })
}

export function readOpenAiErrorMessage(
  data: OpenAiTranscriptionResponse,
  apiKey = ''
): string | undefined {
  return typeof data.error?.message === 'string'
    ? sanitizeOpenAiTranscriptionErrorMessage(data.error.message, apiKey)
    : undefined
}

// gpt-transcribe takes a list of expected languages in place of the singular field others use.
function languageField(model: string): string {
  return /^gpt-(live-)?transcribe/.test(model) ? 'languages[]' : 'language'
}

// OpenAI rejects the whole request when any keyword holds one of these.
const KEYWORD_FORBIDDEN_CHARACTERS = /[<>\r\n]/
// OpenAI's multipart parser caps total form parts near 1,000; leave room for model, languages[], and file.
const MAX_OPENAI_KEYWORDS = 900

export function buildOpenAiTranscriptionForm(
  target: CloudTranscriptionTarget,
  language: string | undefined,
  vocabulary: readonly string[],
  chunks: Float32Array[],
  includeKeywords: boolean
): { form: FormData; hasKeywords: boolean } {
  const wav = encodePcm16Wav(chunks, CLOUD_TRANSCRIPTION_SAMPLE_RATE)
  const wavBlob = new Blob([wav], { type: 'audio/wav' })
  // No response_format: JSON is the default everywhere, and not every provider accepts the field.
  const form = new FormData()
  form.append('model', target.model)
  if (language) {
    form.append(languageField(target.model), language)
  }
  let appended = 0
  if (includeKeywords && target.supportsKeywords) {
    for (const term of vocabulary) {
      if (appended >= MAX_OPENAI_KEYWORDS) {
        break
      }
      const trimmed = term.trim()
      if (trimmed && !KEYWORD_FORBIDDEN_CHARACTERS.test(term)) {
        form.append('keywords[]', trimmed)
        appended += 1
      }
    }
  }
  // A named WAV blob satisfies multipart uploads without temporary files.
  form.append('file', wavBlob, 'dictation.wav')
  return { form, hasKeywords: appended > 0 }
}

export async function uploadOpenAiTranscription(
  target: CloudTranscriptionTarget,
  form: FormData,
  signal: AbortSignal,
  extraHeaders?: Record<string, string>,
  retryWithoutKeywords?: () => FormData
): Promise<string> {
  let response = await postOpenAiTranscription(
    target.url,
    target.apiKey,
    form,
    signal,
    extraHeaders
  )
  // Retry once without keywords if OpenAI rejects the form on an undocumented keyword limit or character.
  if (response.status === 400 && retryWithoutKeywords && !signal.aborted) {
    void response.body?.cancel().catch(() => undefined)
    response = await postOpenAiTranscription(
      target.url,
      target.apiKey,
      retryWithoutKeywords(),
      signal,
      extraHeaders
    )
  }
  const data = (await response.json().catch(() => ({}))) as OpenAiTranscriptionResponse
  const error = readOpenAiErrorMessage(data, target.apiKey)
  if (!response.ok) {
    throw new Error(`${target.label} transcription failed: ${error ?? response.statusText}`)
  }
  if (typeof data.text === 'string') {
    return data.text.trim()
  }
  throw new Error(error ?? `${target.label} transcription response did not include text`)
}
