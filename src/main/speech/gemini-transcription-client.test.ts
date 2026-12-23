import { afterEach, describe, expect, it, vi } from 'vitest'
import { transcribeWithGemini } from './gemini-transcription-client'
import { saveVerifiedGeminiSpeechApiKey } from './openai-api-key-verification'
import { saveGeminiSpeechApiKey } from './gemini-speech-api-key-store'

vi.mock('./gemini-speech-api-key-store', () => ({ saveGeminiSpeechApiKey: vi.fn() }))

const API_KEY = 'AIzaSyTestKey0123456789abcdefghijklmno'
const target = {
  protocol: 'gemini' as const,
  url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-transcribe-1:generateContent',
  model: 'gemini-transcribe-1',
  apiKey: API_KEY,
  label: 'Gemini'
}

function stubGemini(status: number, body: unknown): RequestInit[] {
  const sent: RequestInit[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ ...init, referrer: url })
    return new Response(JSON.stringify(body), { status })
  })
  return sent
}

function transcribe(
  seconds: number,
  language?: string,
  vocabulary: string[] = []
): Promise<string> {
  return transcribeWithGemini(
    target,
    [new Float32Array(seconds * 16000).fill(0.5)],
    language,
    vocabulary,
    new AbortController().signal
  )
}

describe('transcribeWithGemini', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('posts the WAV inline with the language hint and joins the transcript parts', async () => {
    const sent = stubGemini(200, {
      candidates: [{ content: { parts: [{ text: ' Hallo ' }, { text: 'Welt ' }] } }]
    })

    expect(await transcribe(1, 'de')).toBe('Hallo Welt')

    expect(sent[0].referrer).toBe(target.url)
    expect(sent[0].method).toBe('POST')
    expect(sent[0].headers).toEqual({
      'x-goog-api-key': API_KEY,
      'Content-Type': 'application/json'
    })
    const body = JSON.parse(String(sent[0].body))
    expect(body.generationConfig).toEqual({ audioTranscriptionConfig: { languageCodes: ['de'] } })
    const audio = body.contents[0].parts[0].inlineData
    expect(audio.mimeType).toBe('audio/wav')
    const wav = Buffer.from(audio.data, 'base64')
    expect(wav.readUInt32LE(24)).toBe(16000)
    expect(wav.readUInt32LE(40)).toBe(32000)
  })

  it('sends the dictionary as custom vocabulary, keeping its first 1,000 terms', async () => {
    const sent = stubGemini(200, { candidates: [{ content: { parts: [{ text: 'ok' }] } }] })
    const terms = Array.from({ length: 1001 }, (_, i) => `term${i}`)

    await transcribe(1, undefined, ['Orca', 'Kuberyx'])
    await transcribe(1, 'zh', terms)
    await transcribe(1)

    expect(JSON.parse(String(sent[0].body)).generationConfig).toEqual({
      audioTranscriptionConfig: { customVocabulary: ['Orca', 'Kuberyx'] }
    })
    const capped = JSON.parse(String(sent[1].body)).generationConfig.audioTranscriptionConfig
    expect(capped.languageCodes).toEqual(['zh'])
    expect(capped.customVocabulary).toEqual(terms.slice(0, 1000))
    expect(JSON.parse(String(sent[2].body)).generationConfig).toBeUndefined()
  })

  it('accepts only a STOP finish, with or without parts, and refuses cut-off or blocked answers', async () => {
    stubGemini(200, { candidates: [{ finishReason: 'STOP' }] })
    expect(await transcribe(1)).toBe('')

    stubGemini(200, { candidates: [{ finishReason: 'SAFETY' }] })
    await expect(transcribe(1)).rejects.toThrow('Gemini returned no transcript (SAFETY)')

    stubGemini(200, {
      candidates: [{ content: { parts: [{ text: 'cut off mid' }] }, finishReason: 'MAX_TOKENS' }]
    })
    await expect(transcribe(1)).rejects.toThrow('Gemini returned no transcript (MAX_TOKENS)')

    stubGemini(200, {
      candidates: [{ content: { parts: [{ text: 'done' }] }, finishReason: 'STOP' }]
    })
    expect(await transcribe(1)).toBe('done')

    stubGemini(200, { promptFeedback: { blockReason: 'OTHER' } })
    await expect(transcribe(1)).rejects.toThrow('Gemini returned no transcript (OTHER)')
  })

  it('reports API errors without the key Google may echo back', async () => {
    stubGemini(400, {
      error: { message: `API key not valid: ${API_KEY} or AIzaOtherKeyLooksLikeThis12345` }
    })

    await expect(transcribe(1)).rejects.toThrow(
      'Gemini transcription failed: API key not valid: [redacted] or [redacted]'
    )
  })
})

describe('saveVerifiedGeminiSpeechApiKey', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.mocked(saveGeminiSpeechApiKey).mockClear()
  })

  it('refuses a key Google rejects and saves one it accepts', async () => {
    const sent = stubGemini(400, {
      error: { message: 'API key not valid. Please pass a valid API key.' }
    })
    await expect(saveVerifiedGeminiSpeechApiKey(` ${API_KEY} `)).rejects.toThrow(
      'API key not valid. Please pass a valid API key.'
    )
    expect(sent[0].referrer).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-transcribe-1'
    )
    expect(sent[0].method).toBe('GET')
    expect(sent[0].headers).toEqual({ 'x-goog-api-key': API_KEY })
    expect(saveGeminiSpeechApiKey).not.toHaveBeenCalled()

    stubGemini(200, { name: 'models/gemini-transcribe-1' })
    await saveVerifiedGeminiSpeechApiKey(API_KEY)
    expect(saveGeminiSpeechApiKey).toHaveBeenCalledWith(API_KEY)
  })

  it('still saves when Google cannot be reached', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed')
    })
    await saveVerifiedGeminiSpeechApiKey(API_KEY)
    expect(saveGeminiSpeechApiKey).toHaveBeenCalledWith(API_KEY)
  })
})
