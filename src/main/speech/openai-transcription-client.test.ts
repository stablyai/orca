import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelManager } from './model-manager'
import {
  OpenAiTranscriptionSession,
  sanitizeOpenAiTranscriptionErrorMessage
} from './openai-transcription-client'
import type { SttEvent } from './stt-service'
import { createSttSessionState } from './stt-session-state'
import { stopSttDictation } from './stt-session-stop'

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

  it('does not emit an error or start an upload when canceled during cloud finish', async () => {
    let fetchCalls = 0
    const uploadStarted = Promise.withResolvers<void>()
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      fetchCalls += 1
      uploadStarted.resolve()
      return new Promise<Response>((_resolve, reject) => {
        const signal = init.signal
        const abort = (): void =>
          reject(new DOMException('This operation was aborted', 'AbortError'))
        if (signal?.aborted) {
          abort()
          return
        }
        signal?.addEventListener('abort', abort, { once: true })
      })
    })

    const target = {
      url: 'https://api.openai.com/v1/audio/transcriptions',
      model: 'gpt-transcribe',
      apiKey: 'test-key',
      label: 'OpenAI'
    }

    // Cancel during in-flight upload after Finish.
    const cloud = new OpenAiTranscriptionSession(() => target)
    cloud.feedAudio(new Float32Array(160), 16_000)
    const events: SttEvent[] = []
    const state = createSttSessionState({} as ModelManager, () => {
      throw new Error('Unexpected local worker spawn')
    })
    state.sessions.set('desktop', {
      owner: 'desktop',
      streamId: '1',
      sink: (event) => events.push(event),
      config: null,
      modelId: 'openai-gpt-transcribe',
      vocabulary: [],
      engine: null,
      cloud,
      phase: 'active',
      stopPromise: null
    })

    const finishPromise = stopSttDictation(state, 'desktop')
    await uploadStarted.promise
    await stopSttDictation(state, 'desktop', { discard: true })
    await finishPromise
    expect(events).toEqual([{ type: 'stopped' }])

    // Cancel while readTarget() is still awaiting credentials before upload begins.
    const pendingTarget = Promise.withResolvers<typeof target>()
    const cloudReadingKey = new OpenAiTranscriptionSession(() => pendingTarget.promise)
    cloudReadingKey.feedAudio(new Float32Array(160), 16_000)
    const callsBeforeKeyCancel = fetchCalls
    const finishReadingKey = cloudReadingKey.finish()
    cloudReadingKey.cancel()
    pendingTarget.resolve(target)
    expect(await finishReadingKey).toBe('')
    expect(fetchCalls).toBe(callsBeforeKeyCancel)
  })
})
