import { getMainHttpClient } from '../../network/http-client'
import { sanitizeOpenAiTranscriptionErrorMessage } from '../openai-transcription-client'
import { openAiCompatibleSpeechUrl } from '../../../shared/speech/openai-compatible-endpoint'
import {
  READ_ALOUD_CLIP_MAX_BYTES,
  READ_ALOUD_SYNTH_TIMEOUT_MS
} from '../../../shared/speech/read-aloud/read-aloud-limits'
import type { ReadAloudClip } from '../../../shared/speech/read-aloud/read-aloud-params'
import type { ReadAloudServer } from './read-aloud-server-store'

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
  text: string,
  speed = 1
): Promise<ReadAloudClip> {
  const url = openAiCompatibleSpeechUrl(provider.baseUrl)
  // A plain timer (not AbortSignal.timeout) so the deadline also covers reading the body.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), READ_ALOUD_SYNTH_TIMEOUT_MS)
  try {
    const response = await postWithinOrigin(url, {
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
        response_format: 'mp3',
        // Sent only when changed: some OpenAI-compatible servers reject unknown fields.
        ...(speed === 1 ? {} : { speed })
      })
    }).catch((error: unknown) => {
      throw failure(error, controller.signal, provider.apiKey)
    })
    if (!response.ok) {
      throw new ReadAloudSynthesisError(
        'provider_error',
        await providerErrorMessage(response, provider.apiKey),
        response.status
      )
    }
    const bytes = await readLimited(response, READ_ALOUD_CLIP_MAX_BYTES).catch((error: unknown) => {
      throw failure(error, controller.signal, provider.apiKey)
    })
    // The phone plays every clip as audio/mpeg. The body decides: servers mislabel mp3, and label other audio as mp3.
    if (!startsLikeMp3(bytes)) {
      // The header is the server's to write and this message reaches setup errors, so only a plain media type.
      const type = response.headers.get('content-type')?.split(';')[0].trim() ?? ''
      const safe =
        /^[\w.+-]{1,64}\/[\w.+-]{1,64}$/.test(type) &&
        !(provider.apiKey && type.includes(provider.apiKey))
      const labelled = safe ? type : 'no usable type'
      throw new ReadAloudSynthesisError(
        'not_audio',
        `Expected mp3 audio, got ${bytes.length === 0 ? 'an empty reply' : `a reply labelled ${labelled}`}`
      )
    }
    return { mimeType: 'audio/mpeg', audioBase64: Buffer.from(bytes).toString('base64') }
  } finally {
    clearTimeout(timer)
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const MAX_REDIRECTS = 5

/** Follows redirects by hand so the reply text and key never leave the configured server's origin. */
async function postWithinOrigin(
  url: string,
  init: RequestInit & { headers: Record<string, string> }
): Promise<Response> {
  const { origin } = new URL(url)
  let target = url
  let request: RequestInit = { ...init, method: 'POST', redirect: 'manual' }
  for (let hop = 0; ; hop++) {
    const response = await getMainHttpClient().fetch(target, request)
    const location = response.headers.get('location')
    if (!REDIRECT_STATUSES.has(response.status) || !location) {
      return response
    }
    await response.body?.cancel().catch(() => {})
    const next = new URL(location, target)
    if (next.origin !== origin || hop >= MAX_REDIRECTS) {
      const why = next.origin !== origin ? 'to a different origin' : 'too many times'
      throw new ReadAloudSynthesisError(
        'provider_error',
        `Speech server redirected ${why} (HTTP ${response.status})`,
        response.status
      )
    }
    target = next.href
    // As fetch does: only 307 and 308 repeat the POST.
    if (response.status !== 307 && response.status !== 308) {
      const { 'Content-Type': _, ...headers } = init.headers
      request = { ...request, method: 'GET', body: undefined, headers }
    }
  }
}

/** An ID3 tag or an MPEG Layer III frame header. */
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
    // Setup errors reach the log, and a key this short is not redacted: drop a message quoting it.
    const quotesShortKey = apiKey !== '' && apiKey.length < 8 && message.includes(apiKey)
    return message && !quotesShortKey
      ? sanitizeOpenAiTranscriptionErrorMessage(message, apiKey)
      : fallback
  } catch {
    return fallback
  }
}
