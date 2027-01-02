import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  OpenAiTranscriptionSession,
  sanitizeOpenAiTranscriptionErrorMessage
} from './openai-transcription-client'

const policy = vi.hoisted(() => ({ blocked: false }))
vi.mock('../orca-profiles/cloud-auth/active-team-capabilities', async (original) => ({
  ...(await original<object>()),
  isTeamFeatureBlocked: () => policy.blocked
}))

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
})

describe('OpenAiTranscriptionSession streaming', () => {
  const closers: (() => void)[] = []
  afterEach(() => {
    policy.blocked = false
    vi.useRealTimers()
    vi.unstubAllGlobals()
    closers.splice(0).forEach((close) => close())
  })

  type Sent = { type: string; audio?: string; session?: unknown }

  /** A local server that greets, acknowledges the setup, and answers later events through `answer`. */
  async function stream(
    greeting: 'transcription_session' | 'session',
    answer: (event: Sent, send: (event: object) => void, socket: WebSocket) => void,
    uploadReply = (): Response => new Response(JSON.stringify({ text: 'uploaded' })),
    beforeGreeting = (): void => undefined
  ) {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    closers.push(() => {
      server.clients.forEach((client) => client.terminate())
      server.close()
    })
    await new Promise((resolve) => server.once('listening', resolve))
    const received: Sent[] = []
    const requests: { url?: string; authorization?: string }[] = []
    const closed = Promise.withResolvers<void>()
    server.on('connection', (socket, request) => {
      requests.push({ url: request.url, authorization: request.headers.authorization })
      const send = (event: object): void => socket.send(JSON.stringify(event))
      socket.on('close', () => closed.resolve())
      socket.on('message', (data) => {
        const event: Sent = JSON.parse(String(data))
        received.push(event)
        if (event.type === `${greeting}.update`) {
          send({ type: `${greeting}.updated` })
        } else {
          answer(event, send, socket)
        }
      })
      beforeGreeting()
      send({ type: `${greeting}.created` })
    })
    const uploads: Buffer[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const file = init.body instanceof FormData ? init.body.get('file') : null
      if (file instanceof File) {
        uploads.push(Buffer.from(await file.arrayBuffer()).subarray(44))
      }
      return uploadReply()
    })
    const address = server.address()
    const port = typeof address === 'object' ? address?.port : 0
    const session = new OpenAiTranscriptionSession(
      () => ({
        url: `http://127.0.0.1:${port}/v1/audio/transcriptions`,
        model: 'local model',
        apiKey: 'test-key',
        label: 'local'
      }),
      'ko',
      ['Orca', 'orcad']
    )
    const shown: string[] = []
    const listeners = new Set<() => void>()
    const start = (): Promise<void> =>
      session.streamText((text) => {
        shown.push(text)
        listeners.forEach((listener) => listener())
      })
    const showing = (text: string): Promise<void> =>
      new Promise((resolve) => {
        const check = (): void => void (shown.at(-1) === text && resolve())
        listeners.add(check)
        check()
      })
    return { session, start, shown, showing, received, requests, uploads, closed: closed.promise }
  }

  const ITEM = { item_id: 'item_1', content_index: 0 }
  const COMMITTED = { type: 'input_audio_buffer.committed', item_id: 'item_1' }
  const delta = (fields: object): object => ({
    type: 'conversation.item.input_audio_transcription.delta',
    ...ITEM,
    ...fields
  })
  const completed = (transcript: string): object => ({
    type: 'conversation.item.input_audio_transcription.completed',
    ...ITEM,
    transcript
  })
  const quarter = (length: number): Float32Array => new Float32Array(length).fill(0.25)

  it('sends audio recorded before the socket opened, then replaces revised words', async () => {
    let appends = 0
    const run = await stream('transcription_session', (event, send) => {
      if (event.type === 'input_audio_buffer.append') {
        appends += 1
        send(
          appends === 1
            ? delta({ delta: '', committed: '', partial: '오늘 날시', text: '오늘 날시' })
            : delta({ delta: '오늘', committed: '오늘 날씨가', partial: '좋' })
        )
      } else {
        send(COMMITTED)
        send(completed(' 오늘 날씨가 좋네요. '))
      }
    })
    run.session.feedAudio(quarter(1600), 16000)
    await run.start()
    await run.showing('오늘 날시')
    run.session.feedAudio(quarter(1600), 16000)
    await run.showing('오늘 날씨가 좋')
    expect(await run.session.finish()).toBe('오늘 날씨가 좋네요.')
    expect(run.uploads).toEqual([])
    expect(run.requests).toEqual([
      {
        url: '/v1/realtime?intent=transcription&model=local+model',
        authorization: 'Bearer test-key'
      }
    ])
    expect(run.received.map((event) => event.type)).toEqual([
      'transcription_session.update',
      'input_audio_buffer.append',
      'input_audio_buffer.append',
      'input_audio_buffer.commit',
      'transcription_session.update'
    ])
    expect(run.received[0].session).toEqual({
      input_audio_format: 'pcm16',
      sample_rate: 24000,
      input_audio_transcription: { model: 'local model', language: 'ko', prompt: 'Orca, orcad' },
      turn_detection: null
    })
    // 1,600 samples at 16 kHz are 2,400 at 24 kHz, little-endian.
    const pcm = Buffer.from(run.received[1].audio ?? '', 'base64')
    expect(pcm.length).toBe(4800)
    expect(pcm.readInt16LE(0)).toBe(8192)
    expect(pcm.readInt16LE(4798)).toBe(8192)
  })

  it('adds up plain deltas from a server that speaks the current session.update form', async () => {
    const run = await stream('session', (event, send) => {
      if (event.type === 'input_audio_buffer.append') {
        send(delta({ delta: 'hello' }))
        send(delta({ delta: ' there' }))
      } else {
        send(COMMITTED)
        send(completed('Hello there.'))
      }
    })
    await run.start()
    run.session.feedAudio(quarter(160), 16000)
    await run.showing('hello there')
    expect(run.shown).toEqual(['hello', 'hello there'])
    expect(run.received[0].session).toEqual({
      type: 'transcription',
      audio: {
        input: {
          format: { type: 'audio/pcm', rate: 24000 },
          transcription: { model: 'local model', language: 'ko', prompt: 'Orca, orcad' },
          turn_detection: null
        }
      }
    })
    expect(await run.session.finish()).toBe('Hello there.')
    expect(run.uploads).toEqual([])
  })

  it('uploads the whole recording when the socket drops mid-recording', async () => {
    const run = await stream('transcription_session', (_event, send, socket) => {
      send(delta({ text: 'first' }))
      socket.close()
    })
    run.session.feedAudio(quarter(100), 16000)
    await run.start()
    await run.closed
    run.session.feedAudio(quarter(60), 16000)
    expect(await run.session.finish()).toBe('uploaded')
    expect(run.uploads.map((wav) => wav.length)).toEqual([320])
  })

  it('uploads the whole recording when the server ended a turn on its own', async () => {
    const run = await stream('transcription_session', (event, send) => {
      if (event.type === 'input_audio_buffer.append') {
        send(COMMITTED)
        send(completed('first turn'))
      }
    })
    await run.start()
    run.session.feedAudio(quarter(160), 16000)
    await run.showing('first turn')
    expect(await run.session.finish()).toBe('uploaded')
    expect(run.uploads.map((wav) => wav.length)).toEqual([320])
  })

  it('uploads when a turn the server cut itself is only reported after the commit', async () => {
    const run = await stream('transcription_session', (event, send) => {
      if (event.type === 'input_audio_buffer.append') {
        send(delta({ text: 'first turn' }))
      } else {
        send(COMMITTED)
        send(completed('first turn'))
        send({ type: 'input_audio_buffer.committed', item_id: 'item_2' })
      }
    })
    await run.start()
    run.session.feedAudio(quarter(160), 16000)
    await run.showing('first turn')
    expect(await run.session.finish()).toBe('uploaded')
    expect(run.uploads.map((wav) => wav.length)).toEqual([320])
  })

  it('uploads when a slow server is still sending words 10 seconds after the commit', async () => {
    let sendLate = (_event: object): void => undefined
    const run = await stream('transcription_session', (event, send) => {
      if (event.type === 'input_audio_buffer.append') {
        send(delta({ text: 'one' }))
      } else {
        sendLate = send
        send(COMMITTED)
        send(delta({ text: 'one two' }))
      }
    })
    await run.start()
    run.session.feedAudio(quarter(160), 16000)
    await run.showing('one')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const finished = run.session.finish()
    await run.showing('one two')
    vi.advanceTimersByTime(6_000)
    sendLate(delta({ text: 'one two three' }))
    await run.showing('one two three')
    vi.advanceTimersByTime(4_000)
    expect(await finished).toBe('uploaded')
    expect(run.uploads.map((wav) => wav.length)).toEqual([320])
  })

  it('uploads when the server has no realtime endpoint', async () => {
    const run = await stream('transcription_session', () => undefined)
    closers.splice(0).forEach((close) => close())
    await run.start()
    run.session.feedAudio(quarter(160), 16000)
    expect(await run.session.finish()).toBe('uploaded')
    expect(run.uploads.map((wav) => wav.length)).toEqual([320])
  })

  it('sends no vocabulary when the team blocks cloud voice before the greeting', async () => {
    const run = await stream(
      'transcription_session',
      () => undefined,
      undefined,
      () => {
        policy.blocked = true
      }
    )
    await run.start()
    await run.closed
    expect(run.received).toEqual([])
  })

  it('sends nothing more when the team blocks cloud voice before the commit', async () => {
    const run = await stream('transcription_session', (_event, send) =>
      send(delta({ text: 'one' }))
    )
    await run.start()
    run.session.feedAudio(quarter(160), 16000)
    await run.showing('one')
    policy.blocked = true
    await run.session.finish().catch(() => undefined)
    await run.closed
    expect(run.received.map((event) => event.type)).toEqual([
      'transcription_session.update',
      'input_audio_buffer.append'
    ])
  })

  it('uses the completed text when the socket drops right after it and the upload fails', async () => {
    const run = await stream(
      'transcription_session',
      (event, send, socket) => {
        if (event.type === 'input_audio_buffer.append') {
          send(delta({ text: 'draft words' }))
        } else {
          send(COMMITTED)
          send(completed('Complete corrected transcript.'))
          socket.close()
        }
      },
      () => new Response('{}', { status: 503 })
    )
    await run.start()
    run.session.feedAudio(quarter(160), 16000)
    await run.showing('draft words')
    expect(await run.session.finish()).toBe('Complete corrected transcript.')
  })

  it('reports the failed upload when the socket dropped mid-recording', async () => {
    const run = await stream(
      'transcription_session',
      (_event, send, socket) => {
        send(delta({ text: 'early words' }))
        socket.close()
      },
      () => new Response('{}', { status: 503 })
    )
    await run.start()
    run.session.feedAudio(quarter(160), 16000)
    await run.showing('early words')
    await run.closed
    run.session.feedAudio(quarter(160), 16000)
    await expect(run.session.finish()).rejects.toThrow('local transcription failed')
  })

  it('reports the failed upload when the server never completes the text', async () => {
    const commit = Promise.withResolvers<void>()
    const run = await stream(
      'transcription_session',
      (event, send) => {
        if (event.type === 'input_audio_buffer.append') {
          send(delta({ text: 'heard so far' }))
        } else {
          send(COMMITTED)
          commit.resolve()
        }
      },
      () => new Response('{}', { status: 503 })
    )
    await run.start()
    run.session.feedAudio(quarter(160), 16000)
    await run.showing('heard so far')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const finished = run.session.finish()
    await commit.promise
    const rejected = expect(finished).rejects.toThrow('local transcription failed')
    vi.advanceTimersByTime(10_000)
    await rejected
    expect(run.uploads.map((wav) => wav.length)).toEqual([320])
  })

  it('a cancel while finishing closes the socket and uploads nothing', async () => {
    const commit = Promise.withResolvers<void>()
    const run = await stream('transcription_session', (event, send) => {
      if (event.type === 'input_audio_buffer.commit') {
        send(COMMITTED)
        commit.resolve()
      }
    })
    run.session.feedAudio(quarter(160), 16000)
    await run.start()
    await vi.waitUntil(() => run.received.some((event) => event.audio))
    const finished = expect(run.session.finish()).rejects.toThrow('aborted')
    await commit.promise
    run.session.cancel()
    await finished
    await run.closed
    expect(run.uploads).toEqual([])
  })
})
