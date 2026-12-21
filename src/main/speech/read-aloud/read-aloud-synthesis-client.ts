import { getMainHttpClient } from '../../network/http-client'
import { sanitizeOpenAiTranscriptionErrorMessage } from '../openai-transcription-client'
import { openAiCompatibleSpeechUrl } from '../../../shared/speech/openai-compatible-endpoint'
import {
  READ_ALOUD_CLIP_MAX_BYTES,
  READ_ALOUD_SYNTH_TIMEOUT_MS
} from '../../../shared/speech/read-aloud/read-aloud-limits'
import type { ReadAloudClip } from '../../../shared/speech/read-aloud/read-aloud-params'
import type { ReadAloudServer } from './read-aloud-server-store'

const MP3_CONTENT_TYPES: ReadonlySet<string> = new Set(['audio/mpeg', 'audio/mp3', 'audio/mpeg3'])

export type ReadAloudSynthesisErrorCode =
  | 'provider_error'
  | 'clip_too_large'
  | 'not_audio'
  | 'timeout'

/** `code` is what clients branch on; `message` is sanitized detail for logs. */
export class ReadAloudSynthesisError extends Error {
  constructor(
    readonly code: ReadAloudSynthesisErrorCode,
    message: string = code,
    /** Set when the server answered; absent when it never did. */
    readonly httpStatus?: number
  ) {
    super(message)
    this.name = 'ReadAloudSynthesisError'
  }
}

/** Turns one segment of text into one mp3 clip with the saved voice server. */
export async function synthesizeReadAloudClip(
  provider: ReadAloudServer,
  text: string
): Promise<ReadAloudClip> {
  const url = openAiCompatibleSpeechUrl(provider.baseUrl)
  // A plain timer (not AbortSignal.timeout) so the deadline also covers reading the body.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), READ_ALOUD_SYNTH_TIMEOUT_MS)
  try {
    const response = await getMainHttpClient()
      .fetch(url, {
        method: 'POST',
        // Bearer auth only: keep the provider's cookies out of the shared desktop session.
        credentials: 'omit',
        signal: controller.signal,
        // Local servers that take no key get no Authorization header.
        headers: {
          'Content-Type': 'application/json',
          ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {})
        },
        body: JSON.stringify({
          model: provider.model,
          input: text,
          voice: provider.voice,
          response_format: 'mp3'
        })
      })
      .catch((error: unknown) => {
        throw failure(error, controller.signal, provider.apiKey)
      })
    if (!response.ok) {
      throw new ReadAloudSynthesisError(
        'provider_error',
        await providerErrorMessage(response, provider.apiKey),
        response.status
      )
    }
    const contentType = response.headers.get('content-type') ?? ''
    // The phone plays the clip as audio/mpeg, so any other audio type would fail there.
    if (!MP3_CONTENT_TYPES.has(contentType.split(';')[0].trim().toLowerCase())) {
      await response.body?.cancel().catch(() => {})
      throw new ReadAloudSynthesisError(
        'not_audio',
        `Expected mp3 audio, got ${contentType || 'no type'}`
      )
    }
    const bytes = await readLimited(response, READ_ALOUD_CLIP_MAX_BYTES).catch((error: unknown) => {
      throw failure(error, controller.signal, provider.apiKey)
    })
    if (!startsLikeMp3(bytes)) {
      throw new ReadAloudSynthesisError(
        'not_audio',
        bytes.length === 0 ? 'Expected mp3 audio, got an empty reply' : 'The reply is not mp3 audio'
      )
    }
    return { mimeType: 'audio/mpeg', audioBase64: Buffer.from(bytes).toString('base64') }
  } finally {
    clearTimeout(timer)
  }
}

/** An ID3 tag or an MPEG Layer III frame header; the content type alone can be wrong. */
function startsLikeMp3(bytes: Uint8Array): boolean {
  const id3 = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33
  return id3 || (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2)
}

function failure(error: unknown, signal: AbortSignal, apiKey: string): ReadAloudSynthesisError {
  if (error instanceof ReadAloudSynthesisError) {
    return error
  }
  if (signal.aborted) {
    return new ReadAloudSynthesisError('timeout')
  }
  const detail = error instanceof Error ? error.message : String(error)
  return new ReadAloudSynthesisError(
    'provider_error',
    sanitizeOpenAiTranscriptionErrorMessage(detail, apiKey)
  )
}

// An error body worth showing is a line or two of JSON.
const ERROR_BODY_MAX_BYTES = 16 * 1024

/** Stops at `maxBytes` instead of buffering a runaway body. */
async function readLimited(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'))
  if (declared > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new ReadAloudSynthesisError('clip_too_large')
  }
  if (!response.body) {
    return new Uint8Array(0)
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      throw new ReadAloudSynthesisError('clip_too_large')
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

async function providerErrorMessage(response: Response, apiKey: string): Promise<string> {
  const fallback = `Speech request failed (HTTP ${response.status})`
  try {
    const body = await readLimited(response, ERROR_BODY_MAX_BYTES)
    const data: unknown = JSON.parse(new TextDecoder().decode(body))
    const message =
      typeof data === 'object' &&
      data !== null &&
      'error' in data &&
      typeof data.error === 'object' &&
      data.error !== null &&
      'message' in data.error &&
      typeof data.error.message === 'string'
        ? data.error.message
        : ''
    return message ? sanitizeOpenAiTranscriptionErrorMessage(message, apiKey) : fallback
  } catch {
    return fallback
  }
}
