import { gunzipSync, gzipSync } from 'node:zlib'
import { once } from 'node:events'
import { WebSocketServer, type RawData } from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DoubaoSpeechCredentials } from '../../shared/speech/speech-types'
import type { SttEvent } from './stt-service'
import { DoubaoRealtimeSession } from './doubao-realtime-session'
import { verifyDoubaoSpeechCredentials } from './doubao-credential-verification'

const servers: WebSocketServer[] = []
const sessions: DoubaoRealtimeSession[] = []

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function listen(): Promise<{ server: WebSocketServer; endpoint: string }> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  servers.push(server)
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('WebSocket test server did not bind a TCP port')
  }
  return { server, endpoint: `ws://127.0.0.1:${address.port}` }
}

function makeSession(
  endpoint: string,
  credentials: DoubaoSpeechCredentials,
  sink: (event: SttEvent) => void,
  onFailure: (error: string) => void,
  finishTimeoutMs?: number
): DoubaoRealtimeSession {
  const session = new DoubaoRealtimeSession({
    endpoint,
    credentials,
    language: 'zh',
    vocabulary: ['Orca'],
    sink,
    onFailure,
    finishTimeoutMs
  })
  sessions.push(session)
  return session
}

function clientFrame(data: RawData): {
  type: number
  sequence?: number
  payload: unknown
} {
  const frame = Buffer.isBuffer(data)
    ? data
    : data instanceof ArrayBuffer
      ? Buffer.from(data)
      : Buffer.concat(data)
  const type = frame[1] >> 4
  if (type === 1) {
    const length = frame.readUInt32BE(4)
    return {
      type,
      payload: JSON.parse(gunzipSync(frame.subarray(8, 8 + length)).toString('utf8'))
    }
  }
  const sequence = frame.readInt32BE(4)
  const length = frame.readUInt32BE(8)
  return { type, sequence, payload: gunzipSync(frame.subarray(12, 12 + length)) }
}

function recordValue(value: unknown): Record<string, unknown> {
  if (isRecord(value)) {
    return value
  }
  throw new Error('Expected a JSON object')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function bufferValue(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) {
    return value
  }
  throw new Error('Expected an audio buffer')
}

function serverFrame(message: unknown, compressed = true): Buffer {
  const json = Buffer.from(JSON.stringify(message))
  const payload = compressed ? gzipSync(json) : json
  const frame = Buffer.alloc(8 + payload.byteLength)
  frame.set([0x11, 0x90, compressed ? 0x11 : 0x10, 0], 0)
  frame.writeUInt32BE(payload.byteLength, 4)
  payload.copy(frame, 8)
  return frame
}

function apiKeyCredentials(): DoubaoSpeechCredentials {
  return {
    authMode: 'api-key',
    apiKey: 'doubao-api-secret',
    appKey: '',
    accessKey: '',
    resourceId: 'volc.seedasr.sauc.duration'
  }
}

afterEach(async () => {
  for (const session of sessions.splice(0)) {
    session.cancel()
  }
  for (const server of servers.splice(0)) {
    for (const socket of server.clients) {
      socket.terminate()
    }
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  vi.useRealTimers()
})

describe('DoubaoRealtimeSession', () => {
  it('verifies both upgrade auth and the initial client request before saving', async () => {
    const { server, endpoint } = await listen()
    const checked = deferred<{
      headers: Record<string, string | string[] | undefined>
      request: Record<string, unknown>
    }>()
    server.on('connection', (socket, request) => {
      socket.once('message', (data) => {
        checked.resolve({
          headers: request.headers,
          request: recordValue(clientFrame(data).payload)
        })
      })
    })

    await verifyDoubaoSpeechCredentials(apiKeyCredentials(), endpoint)
    const result = await checked.promise

    expect(result.headers['x-api-key']).toBe('doubao-api-secret')
    expect(result.headers['x-api-resource-id']).toBe('volc.seedasr.sauc.duration')
    expect(result.request).toMatchObject({
      audio: { format: 'pcm', rate: 16_000 },
      request: { show_utterances: true, enable_nonstream: true }
    })
  })

  it('queues pre-open audio, sends 200 ms PCM16 frames, and streams deduplicated final phrases', async () => {
    const { server, endpoint } = await listen()
    const receivedAudio = deferred<{ sequence: number; payload: Buffer }>()
    const partialSeen = deferred<void>()
    const finalSeen = deferred<void>()
    const events: SttEvent[] = []
    const request: { current: Record<string, unknown> | null } = { current: null }
    let headers: Record<string, string | string[] | undefined> = {}
    server.on('connection', (socket, req) => {
      headers = req.headers
      socket.on('message', (data) => {
        const frame = clientFrame(data)
        if (frame.type === 1) {
          request.current = recordValue(frame.payload)
        } else if (frame.type === 2 && typeof frame.sequence === 'number' && frame.sequence > 0) {
          receivedAudio.resolve({
            sequence: frame.sequence,
            payload: bufferValue(frame.payload)
          })
          socket.send(
            serverFrame({
              result: {
                utterances: [{ text: '你好', definite: false, start_time: 0, end_time: 200 }]
              }
            })
          )
          socket.send(
            serverFrame({
              result: {
                utterances: [{ text: '你好', definite: true, start_time: 0, end_time: 200 }]
              }
            })
          )
          socket.send(
            serverFrame({
              result: {
                utterances: [{ text: '你好', definite: true, start_time: 0, end_time: 200 }]
              }
            })
          )
        } else if (frame.type === 2 && typeof frame.sequence === 'number' && frame.sequence < 0) {
          socket.send(
            serverFrame({
              is_last_package: true,
              result: {
                is_last_package: true,
                utterances: [{ text: '你好', definite: true, start_time: 0, end_time: 200 }]
              }
            })
          )
        }
      })
    })
    const session = makeSession(
      endpoint,
      apiKeyCredentials(),
      (event) => {
        events.push(event)
        if (event.type === 'partial' && event.text) {
          partialSeen.resolve()
        }
        if (event.type === 'final') {
          finalSeen.resolve()
        }
      },
      () => {}
    )
    session.feedAudio(new Float32Array(9600).fill(0.5), 48_000)
    await session.ready

    const audio = await receivedAudio.promise
    await Promise.all([partialSeen.promise, finalSeen.promise])
    expect(audio.sequence).toBe(1)
    expect(audio.payload.byteLength).toBe(6400)
    expect(headers['x-api-key']).toBe('doubao-api-secret')
    expect(headers['x-api-resource-id']).toBe('volc.seedasr.sauc.duration')
    expect(headers['x-api-connect-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    )
    expect(request.current?.audio).toMatchObject({ rate: 16_000, bits: 16, channel: 1 })
    expect(JSON.stringify(request.current)).toContain('Orca')
    expect(JSON.stringify(request.current)).not.toContain('doubao-api-secret')

    await session.finish()
    expect(events.filter((event) => event.type === 'final')).toHaveLength(1)
    expect(
      events
        .filter(
          (event): event is Extract<SttEvent, { type: 'partial' }> => event.type === 'partial'
        )
        .map((event) => event.text)
    ).toEqual(['你好', ''])
  })

  it('processes a compressed final response before a following socket close', async () => {
    const { server, endpoint } = await listen()
    const events: SttEvent[] = []
    let failure: string | null = null
    server.on('connection', (socket) => {
      socket.on('message', (data) => {
        if (clientFrame(data).type !== 2) {
          return
        }
        socket.send(
          serverFrame({
            is_last_package: true,
            padding: 'x'.repeat(700_000),
            result: {
              is_last_package: true,
              utterances: [{ text: 'final phrase', definite: true, start_time: 0, end_time: 300 }]
            }
          }),
          () => socket.close(1000, 'complete')
        )
      })
    })
    const session = makeSession(
      endpoint,
      apiKeyCredentials(),
      (event) => events.push(event),
      (error) => {
        failure = error
      }
    )
    await session.ready
    await session.finish()

    expect(events).toContainEqual({ type: 'final', text: 'final phrase' })
    expect(failure).toBeNull()
  })

  it('uses App ID and access token headers without an API key header', async () => {
    const { server, endpoint } = await listen()
    const connected = deferred<Record<string, string | string[] | undefined>>()
    server.on('connection', (_socket, request) => connected.resolve(request.headers))
    const session = makeSession(
      endpoint,
      {
        ...apiKeyCredentials(),
        authMode: 'app-token',
        apiKey: '',
        appKey: 'doubao-app-id',
        accessKey: 'doubao-access-token'
      },
      () => {},
      () => {}
    )
    await session.ready
    const headers = await connected.promise

    expect(headers['x-api-app-key']).toBe('doubao-app-id')
    expect(headers['x-api-access-key']).toBe('doubao-access-token')
    expect(headers['x-api-key']).toBeUndefined()
  })

  it('waits for the final package and rejects a server finalization timeout', async () => {
    const { server, endpoint } = await listen()
    server.on('connection', (socket) => {
      socket.on('message', (data) => {
        if (clientFrame(data).type === 1) {
          socket.send(serverFrame({ result: { utterances: [] } }, false))
        }
      })
    })
    const session = makeSession(
      endpoint,
      apiKeyCredentials(),
      () => {},
      () => {},
      50
    )
    await session.ready
    vi.useFakeTimers()
    const finish = session.finish()
    const rejected = expect(finish).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(50)

    await rejected
  })

  it('preserves finalized text and redacts credentials on a mid-stream disconnect', async () => {
    const { server, endpoint } = await listen()
    const finalSeen = deferred<void>()
    const failed = deferred<string>()
    const events: SttEvent[] = []
    const credentials = apiKeyCredentials()
    server.on('connection', (socket) => {
      socket.on('message', (data) => {
        if (clientFrame(data).type === 1) {
          socket.send(serverFrame({ result: { utterances: [] } }, false))
          return
        }
        socket.send(
          serverFrame({
            result: {
              utterances: [{ text: 'first phrase', definite: true, start_time: 0, end_time: 100 }]
            }
          }),
          () => socket.close(4001, `token rejected: ${credentials.apiKey}`)
        )
      })
    })
    const session = makeSession(
      endpoint,
      credentials,
      (event) => {
        events.push(event)
        if (event.type === 'final') {
          finalSeen.resolve()
        }
      },
      (error) => {
        events.push({ type: 'error', error })
        events.push({ type: 'stopped' })
        failed.resolve(error)
      }
    )
    session.feedAudio(new Float32Array(3200).fill(0.25), 16_000)
    await session.ready
    await finalSeen.promise
    const error = await failed.promise

    expect(events.map((event) => event.type)).toEqual(['final', 'error', 'stopped'])
    expect(events[0]).toMatchObject({ text: 'first phrase' })
    expect(error).not.toContain(credentials.apiKey)
  })

  it('cancels an open socket without waiting for transcription results', async () => {
    const { server, endpoint } = await listen()
    const closed = deferred<void>()
    server.on('connection', (socket) => socket.once('close', () => closed.resolve()))
    const session = makeSession(
      endpoint,
      apiKeyCredentials(),
      () => {},
      () => {}
    )
    await session.ready
    session.cancel()

    await closed.promise
  })
})
