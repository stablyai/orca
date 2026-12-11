import { resolveCloudTranscriptionTarget } from './cloud-transcription-target'
import { elevenLabsSpeechKey } from './elevenlabs-api-key-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CloudTranscriptionSession,
  sanitizeTranscriptionErrorMessage
} from './cloud-transcription-client'

describe('sanitizeTranscriptionErrorMessage', () => {
  it('does not expose the invalid OpenAI API key echoed by the provider', () => {
    expect(
      sanitizeTranscriptionErrorMessage(
        'Incorrect API key provided: fsdfdsfsdf. You can find your API key at https://platform.openai.com/account/api-keys.'
      )
    ).toBe('Incorrect OpenAI API key provided.')
  })

  it('redacts API keys and bearer tokens from other provider errors', () => {
    expect(
      sanitizeTranscriptionErrorMessage(
        'Request failed for sk-testSecret123 with Authorization: Bearer token-value_123'
      )
    ).toBe('Request failed for [redacted] with Authorization: Bearer [redacted]')
  })
})

describe('CloudTranscriptionSession', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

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
      const file = form.get('file')
      if (!(file instanceof File)) {
        throw new Error('Expected WAV upload')
      }
      expect(file.name).toBe('dictation.wav')
      expect(file.type).toBe('audio/wav')
      uploads.push(Buffer.from(await file.arrayBuffer()))
      return new Response(JSON.stringify({ text: ' complete dictation ' }))
    })
    const session = new CloudTranscriptionSession(
      () => ({
        format: 'openai',
        url: 'https://api.openai.com/v1/audio/transcriptions',
        model: 'gpt-transcribe',
        apiKey: 'test-key',
        label: 'OpenAI'
      }),
      'de'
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

  it('uses Scribe multipart fields and sends its key only to the fixed ElevenLabs host', async () => {
    vi.spyOn(elevenLabsSpeechKey, 'read').mockResolvedValue('test-only-scribe-key')
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      expect(url).toBe('https://api.elevenlabs.io/v1/speech-to-text')
      expect(init.headers).toEqual({ 'xi-api-key': 'test-only-scribe-key' })
      expect(init.redirect).toBe('error')
      const form = init.body
      if (!(form instanceof FormData)) {
        throw new Error('Expected multipart body')
      }
      expect(form.get('file')).toBeInstanceOf(File)
      expect(form.get('model_id')).toBe('scribe_v3')
      expect(form.get('language_code')).toBe('pt')
      expect(form.get('tag_audio_events')).toBe('false')
      expect(form.has('model')).toBe(false)
      expect(form.has('language')).toBe(false)
      return Response.json({ text: '  Olá!  ' })
    })
    const session = new CloudTranscriptionSession(
      () => resolveCloudTranscriptionTarget('elevenlabs-scribe-v3'),
      'pt'
    )
    session.feedAudio(new Float32Array(160), 16000)
    expect(await session.finish()).toBe('Olá!')
  })

  it('redacts a Scribe key from a provider error and omits automatic language hints', async () => {
    vi.spyOn(elevenLabsSpeechKey, 'read').mockResolvedValue('test-only-scribe-key')
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      if (!(init.body instanceof FormData)) {
        throw new Error('Expected multipart body')
      }
      expect(init.body.has('language_code')).toBe(false)
      return Response.json(
        { detail: { message: 'Invalid key: test-only-scribe-key' } },
        { status: 401 }
      )
    })
    const session = new CloudTranscriptionSession(() =>
      resolveCloudTranscriptionTarget('elevenlabs-scribe-v3')
    )
    session.feedAudio(new Float32Array(160), 16000)
    await expect(session.finish()).rejects.toThrow(
      'ElevenLabs transcription failed: Invalid key: [redacted]'
    )
  })

  it('sends a keyless server the singular language field and no Authorization header', async () => {
    let sent: RequestInit | undefined
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent = init
      return new Response(JSON.stringify({ text: 'hola' }))
    })
    const session = new CloudTranscriptionSession(
      () => ({
        format: 'openai',
        url: 'http://127.0.0.1:8000/v1/audio/transcriptions',
        model: 'whisper-large-v3-turbo',
        apiKey: '',
        label: '127.0.0.1:8000'
      }),
      'es'
    )
    session.feedAudio(new Float32Array(160), 16000)

    expect(await session.finish()).toBe('hola')
    const form = sent?.body
    if (!(form instanceof FormData)) {
      throw new Error('Expected multipart body')
    }
    expect(form.get('language')).toBe('es')
    expect(form.has('languages[]')).toBe(false)
    expect(sent?.headers).toEqual({})
  })
})
