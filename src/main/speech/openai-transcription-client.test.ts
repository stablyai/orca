import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_OPENAI_TRANSCRIPTION_KEYWORDS,
  OpenAiTranscriptionSession,
  sanitizeOpenAiTranscriptionErrorMessage,
  sanitizeOpenAiTranscriptionKeywords
} from './openai-transcription-client'

describe('sanitizeOpenAiTranscriptionErrorMessage', () => {
  it('does not expose the invalid OpenAI API key echoed by the provider', () => {
    expect(
      sanitizeOpenAiTranscriptionErrorMessage(
        'Incorrect API key provided: fsdfdsfsdf. You can find your API key at https://platform.openai.com/account/api-keys.'
      )
    ).toBe('Incorrect OpenAI API key provided.')
  })

  it('redacts API keys and bearer tokens from other provider errors', () => {
    expect(
      sanitizeOpenAiTranscriptionErrorMessage(
        'Request failed for sk-testSecret123 with Authorization: Bearer token-value_123'
      )
    ).toBe('Request failed for [redacted] with Authorization: Bearer [redacted]')
  })
})

describe('sanitizeOpenAiTranscriptionKeywords', () => {
  it('trims, deduplicates, drops values rejected by gpt-transcribe, and caps count', () => {
    expect(
      sanitizeOpenAiTranscriptionKeywords([
        '  Orca  ',
        '',
        '   ',
        'Orca',
        'Vec<T>',
        'a>b',
        'line1\nline2',
        'line1\rline2',
        'torch.compile',
        'C++'
      ])
    ).toEqual(['Orca', 'torch.compile', 'C++'])

    const oversized = Array.from(
      { length: MAX_OPENAI_TRANSCRIPTION_KEYWORDS + 25 },
      (_, i) => `Term${i}`
    )
    const capped = sanitizeOpenAiTranscriptionKeywords(oversized)
    expect(capped).toHaveLength(MAX_OPENAI_TRANSCRIPTION_KEYWORDS)
    expect(capped[0]).toBe('Term0')
    expect(capped.at(-1)).toBe(`Term${MAX_OPENAI_TRANSCRIPTION_KEYWORDS - 1}`)
  })
})

describe('OpenAiTranscriptionSession', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('preserves multipart WAV bytes across owned, resampled and empty audio chunks', async () => {
    const uploads: Buffer[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      expect(url).toBe('https://api.openai.com/v1/audio/transcriptions')
      expect(init.method).toBe('POST')
      expect(init.headers).toEqual({ Authorization: 'Bearer test-key' })
      const form = init.body
      if (!(form instanceof FormData)) {
        throw new Error('Expected multipart body')
      }
      expect(form.get('model')).toBe('gpt-transcribe')
      expect(form.getAll('languages[]')).toEqual(['de'])
      expect(form.has('language')).toBe(false)
      expect(form.getAll('keywords[]')).toEqual(['Orca', 'FSDP2'])
      const file = form.get('file')
      if (!(file instanceof File)) {
        throw new Error('Expected WAV upload')
      }
      expect(file.name).toBe('dictation.wav')
      expect(file.type).toBe('audio/wav')
      uploads.push(Buffer.from(await file.arrayBuffer()))
      return new Response(JSON.stringify({ text: ' complete dictation ' }))
    })
    const session = new OpenAiTranscriptionSession(
      () => ({
        url: 'https://api.openai.com/v1/audio/transcriptions',
        model: 'gpt-transcribe',
        apiKey: 'test-key',
        label: 'OpenAI'
      }),
      'de',
      ['Orca', 'bad<tag>', 'FSDP2', 'Orca']
    )
    const input = new Float32Array([
      -2,
      -1,
      -0.5,
      -1 / 65536,
      0,
      0.5,
      1,
      2,
      Number.NaN,
      Infinity,
      -Infinity
    ])
    session.feedAudio(input, 16000)
    input.fill(0)
    session.feedAudio(new Float32Array(), 16000)
    session.feedAudio(new Float32Array([0, 0.25, 0.5, 0.75, 1, 1.25]), 48000)
    expect(await session.finish()).toBe('complete dictation')
    expect(await session.finish()).toBe('')
    expect(uploads).toHaveLength(1)
    const wav = uploads[0]
    expect(wav.subarray(0, 44).toString('hex')).toBe(
      '524946463e00000057415645666d74201000000001000100803e0000007d000002001000646174611a000000'
    )
    expect(Array.from({ length: 13 }, (_, i) => wav.readInt16LE(44 + i * 2))).toEqual([
      -32768, -32768, -16384, 0, 0, 16384, 32767, 32767, 0, 32767, -32768, 0, 24575
    ])
  })

  it('sends a keyless server the singular language field and no Authorization header', async () => {
    let sent: RequestInit | undefined
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent = init
      return new Response(JSON.stringify({ text: 'hola' }))
    })
    const session = new OpenAiTranscriptionSession(
      () => ({
        url: 'http://127.0.0.1:8000/v1/audio/transcriptions',
        model: 'whisper-large-v3-turbo',
        apiKey: '',
        label: '127.0.0.1:8000'
      }),
      'es',
      ['Orca', 'FSDP2']
    )
    session.feedAudio(new Float32Array(160), 16000)

    expect(await session.finish()).toBe('hola')
    const form = sent?.body
    if (!(form instanceof FormData)) {
      throw new Error('Expected multipart body')
    }
    expect(form.get('language')).toBe('es')
    expect(form.has('languages[]')).toBe(false)
    expect(form.has('keywords[]')).toBe(false)
    expect(sent?.headers).toEqual({})
  })
})
