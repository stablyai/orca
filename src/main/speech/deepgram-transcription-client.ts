import { getMainHttpClient } from '../network/http-client'
import { assertTeamAllowsCloudVoice } from './voice-team-policy'
import { saveDeepgramSpeechApiKey } from './deepgram-api-key-store'
import type { CloudTranscriptionTarget } from './cloud-transcription-target'
import type { DictationTextSettings } from '../../shared/speech/dictation/dictation-text-pipeline'

export const DEEPGRAM_TRANSCRIPTION_URL = 'https://api.deepgram.com/v1/listen'
const KEY_CHECK_TIMEOUT_MS = 10_000
// Deepgram documents up to 100 keyterms and rejects more than 500 keyterm tokens. Bytes stand in for
// tokens (CJK is about a token per 3-byte character) and keep the query string short.
const MAX_DEEPGRAM_KEYTERMS = 100
const MAX_DEEPGRAM_KEYTERM_BYTES = 1200
// Over the token limit, or a URL a server or proxy finds too long.
const KEYTERM_REJECTION_STATUSES = [400, 414, 431]

type DeepgramResponse = {
  results?: { channels?: { alternatives?: { transcript?: unknown }[] }[] }
  err_msg?: unknown
}

function postDeepgram(
  url: string,
  apiKey: string,
  body: Blob | undefined,
  signal: AbortSignal
): Promise<Response> {
  return getMainHttpClient().fetch(url, {
    method: 'POST',
    credentials: 'omit',
    signal,
    beforeSend: assertTeamAllowsCloudVoice,
    headers: {
      Authorization: `Token ${apiKey}`,
      ...(body ? { 'Content-Type': 'audio/wav' } : {})
    },
    body
  })
}

function readDeepgramError(data: DeepgramResponse, apiKey: string): string | undefined {
  return typeof data.err_msg === 'string'
    ? data.err_msg.split(apiKey).join('[redacted]')
    : undefined
}

export async function uploadToDeepgram(
  target: CloudTranscriptionTarget,
  wav: Blob,
  language: string | undefined,
  vocabulary: readonly string[],
  signal: AbortSignal,
  settings: Partial<DictationTextSettings> = {}
): Promise<string> {
  // Without a language Deepgram assumes English. 'multi' detects it, including switches mid-sentence,
  // but not az, cy, hy, is, kk, ne, sw or ur: those need the language picked.
  const params = new URLSearchParams({ model: target.model, language: language ?? 'multi' })
  // Smart formatting includes punctuation; without it, ask for punctuation alone.
  params.set(settings.deepgramSmartFormat === false ? 'punctuate' : 'smart_format', 'true')
  // Deepgram drops "um" and "uh" unless asked, and only keeps them for an English language.
  if (settings.removeFillerWords === false) {
    params.set('filler_words', 'true')
  }
  if (settings.deepgramProfanityFilter === true) {
    params.set('profanity_filter', 'true')
  }
  const plainUrl = `${target.url}?${params}`
  let keytermCount = 0
  let keytermBytes = 0
  // Earlier terms win: the repo's come first.
  for (const term of vocabulary.map((entry) => entry.trim()).filter(Boolean)) {
    keytermBytes += Buffer.byteLength(term)
    if (keytermCount === MAX_DEEPGRAM_KEYTERMS || keytermBytes > MAX_DEEPGRAM_KEYTERM_BYTES) {
      break
    }
    params.append('keyterm', term)
    keytermCount += 1
  }

  let response = await postDeepgram(`${target.url}?${params}`, target.apiKey, wav, signal)
  // A rejected dictionary must not cost the dictation.
  if (KEYTERM_REJECTION_STATUSES.includes(response.status) && keytermCount > 0 && !signal.aborted) {
    void response.body?.cancel().catch(() => undefined)
    response = await postDeepgram(plainUrl, target.apiKey, wav, signal)
  }
  const data: DeepgramResponse = await response.json().catch(() => ({}))
  const error = readDeepgramError(data, target.apiKey)
  if (!response.ok) {
    throw new Error(`${target.label} transcription failed: ${error ?? response.statusText}`)
  }
  const transcript = data.results?.channels?.[0]?.alternatives?.[0]?.transcript
  if (typeof transcript === 'string') {
    return transcript.trim()
  }
  throw new Error(error ?? `${target.label} transcription response did not include text`)
}

/** Refuses keys Deepgram rejects for transcription; offline or other failures still save, like OpenAI. */
export async function saveVerifiedDeepgramSpeechApiKey(apiKey: string): Promise<void> {
  assertTeamAllowsCloudVoice()
  const trimmed = apiKey.trim()
  if (trimmed) {
    let response: Response | undefined
    try {
      // A request with no audio is refused before any transcription, after the key is checked.
      response = await postDeepgram(
        `${DEEPGRAM_TRANSCRIPTION_URL}?model=nova-3`,
        trimmed,
        undefined,
        AbortSignal.timeout(KEY_CHECK_TIMEOUT_MS)
      )
    } catch {
      // Offline still saves; the team's rule does not.
      assertTeamAllowsCloudVoice()
    }
    if (response?.status === 401 || response?.status === 403) {
      const data: DeepgramResponse = await response.json().catch(() => ({}))
      throw new Error(readDeepgramError(data, trimmed) ?? 'Deepgram rejected this API key.')
    }
    void response?.body?.cancel().catch(() => undefined)
  }
  await saveDeepgramSpeechApiKey(apiKey)
}
