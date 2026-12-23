import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  OpenAiTranscriptionSession,
  sanitizeOpenAiTranscriptionErrorMessage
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
      expect(form.getAll('keywords[]')).toEqual(['Orca', 'transcribe.cpp'])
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
        label: 'OpenAI',
        supportsKeywords: true
      }),
      'de',
      ['Orca', 'Vec<T>', 'two\nlines', 'two\rlines', '   ', 'transcribe.cpp']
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

  it('sends a keyless server the singular language field, no keywords and no Authorization header', async () => {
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
      ['Orca']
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

  it('omits keywords for an OpenAI-compatible server even when its model is gpt-transcribe', async () => {
    let sent: RequestInit | undefined
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent = init
      return new Response(JSON.stringify({ text: 'ok' }))
    })
    const session = new OpenAiTranscriptionSession(
      () => ({
        url: 'http://127.0.0.1:8000/v1/audio/transcriptions',
        model: 'gpt-transcribe',
        apiKey: 'compat-key',
        label: '127.0.0.1:8000'
      }),
      'en',
      ['Orca']
    )
    session.feedAudio(new Float32Array(160), 16000)

    expect(await session.finish()).toBe('ok')
    const form = sent?.body
    if (!(form instanceof FormData)) {
      throw new Error('Expected multipart body')
    }
    expect(form.getAll('languages[]')).toEqual(['en'])
    expect(form.has('keywords[]')).toBe(false)
  })

  it('caps gpt-transcribe keywords to stay under the multipart part limit while keeping earlier terms', async () => {
    let sent: RequestInit | undefined
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent = init
      return new Response(JSON.stringify({ text: 'ok' }))
    })
    const vocabulary = Array.from({ length: 950 }, (_, index) => `term-${index}`)
    const session = new OpenAiTranscriptionSession(
      () => ({
        url: 'https://api.openai.com/v1/audio/transcriptions',
        model: 'gpt-transcribe',
        apiKey: 'test-key',
        label: 'OpenAI',
        supportsKeywords: true
      }),
      'en',
      vocabulary
    )
    session.feedAudio(new Float32Array(160), 16000)

    expect(await session.finish()).toBe('ok')
    const form = sent?.body
    if (!(form instanceof FormData)) {
      throw new Error('Expected multipart body')
    }
    const keywords = form.getAll('keywords[]')
    expect(keywords).toHaveLength(900)
    expect(keywords[0]).toBe('term-0')
    expect(keywords[899]).toBe('term-899')
  })

  it('retries once without keywords when OpenAI rejects a request with 400', async () => {
    const attempts: FormData[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      if (!(init.body instanceof FormData)) {
        throw new Error('Expected multipart body')
      }
      attempts.push(init.body)
      if (attempts.length === 1) {
        return new Response(JSON.stringify({ error: { message: 'Invalid request.' } }), {
          status: 400
        })
      }
      return new Response(JSON.stringify({ text: 'recovered dictation' }))
    })
    const session = new OpenAiTranscriptionSession(
      () => ({
        url: 'https://api.openai.com/v1/audio/transcriptions',
        model: 'gpt-transcribe',
        apiKey: 'test-key',
        label: 'OpenAI',
        supportsKeywords: true
      }),
      'en',
      ['Orca']
    )
    session.feedAudio(new Float32Array(160), 16000)

    expect(await session.finish()).toBe('recovered dictation')
    expect(attempts).toHaveLength(2)
    expect(attempts[0].getAll('keywords[]')).toEqual(['Orca'])
    expect(attempts[1].has('keywords[]')).toBe(false)
    expect(attempts[1].get('model')).toBe('gpt-transcribe')
    expect(attempts[1].getAll('languages[]')).toEqual(['en'])
  })

  it('emits throttled partial previews and aborts an in-flight preview before the final pass', async () => {
    const phases: (string | null)[] = []
    let abortedInFlight = false
    let releaseSecondPreview: (() => void) | undefined
    let previewCount = 0

    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const phase = new Headers(init.headers).get('X-Orca-Transcription-Phase')
      phases.push(phase)
      if (phase === 'partial') {
        previewCount += 1
        if (previewCount === 1) {
          return new Response(JSON.stringify({ text: 'hello' }))
        }
        return await new Promise<Response>((resolve, reject) => {
          releaseSecondPreview = () => resolve(new Response(JSON.stringify({ text: 'stale' })))
          init.signal?.addEventListener('abort', () => {
            abortedInFlight = true
            reject(new DOMException('Aborted', 'AbortError'))
          })
        })
      }
      return new Response(JSON.stringify({ text: 'Hello, world.' }))
    })

    const partials: string[] = []
    const session = new OpenAiTranscriptionSession(
      () => ({
        url: 'http://127.0.0.1:8765/v1/audio/transcriptions',
        model: 'large-v3-turbo',
        apiKey: '',
        label: '127.0.0.1:8765',
        livePreview: true
      }),
      undefined,
      [],
      {
        onPartial: (text) => partials.push(text),
        previewIntervalMs: 10,
        minPreviewSamples: 160
      }
    )

    session.feedAudio(new Float32Array(320), 16000)
    await vi.waitFor(() => expect(partials).toEqual(['hello']))

    session.feedAudio(new Float32Array(320), 16000)
    await vi.waitFor(() => expect(releaseSecondPreview).toBeDefined())

    const finalText = await session.finish()
    expect(abortedInFlight).toBe(true)
    expect(finalText).toBe('Hello, world.')
    expect(partials).toEqual(['hello'])
    expect(phases).toEqual(['partial', 'partial', 'final'])
  })

  it('does not send previews without opt-in livePreview and reads the provider once at finish', async () => {
    const calls: RequestInit[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      calls.push(init)
      return new Response(JSON.stringify({ text: 'final only' }))
    })

    let currentKey = 'old-key'
    const partials: string[] = []
    const session = new OpenAiTranscriptionSession(
      () => ({
        url: 'http://127.0.0.1:8765/v1/audio/transcriptions',
        model: 'large-v3-turbo',
        apiKey: currentKey,
        label: '127.0.0.1:8765'
      }),
      undefined,
      [],
      {
        onPartial: (text) => partials.push(text),
        previewIntervalMs: 5,
        minPreviewSamples: 160
      }
    )

    vi.useFakeTimers()
    try {
      session.feedAudio(new Float32Array(320), 16000)
      await vi.advanceTimersByTimeAsync(50)
      expect(calls).toHaveLength(0)
      expect(partials).toEqual([])
      expect(session.hasEmittedPartial()).toBe(false)

      currentKey = 'new-key'
      expect(await session.finish()).toBe('final only')
      expect(calls).toHaveLength(1)
      expect(calls[0].headers).toEqual({ Authorization: 'Bearer new-key' })
    } finally {
      vi.useRealTimers()
    }
  })
})
