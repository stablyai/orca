import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { openAiCompatibleRealtimeUrl } from '../../shared/speech/openai-compatible-endpoint'
import { OpenAiTranscriptionSession } from './openai-transcription-client'

type Event = { type: string; audio?: string }

let server: Server | undefined

async function listen(onEvent: (socket: WebSocket, event: Event) => void) {
  const uploads: number[] = []
  const events: Event[] = []
  server = createServer((request, response) => {
    let bytes = 0
    request.on('data', (chunk: Buffer) => (bytes += chunk.length))
    request.on('end', () => {
      uploads.push(bytes)
      response.end(JSON.stringify({ text: 'uploaded' }))
    })
  })
  new WebSocketServer({ server }).on('connection', (socket) => {
    socket.on('message', (data) => {
      const event: Event = JSON.parse(data.toString())
      events.push(event)
      onEvent(socket, event)
    })
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('server has no port')
  }
  const base = `http://127.0.0.1:${address.port}/v1`
  const session = new OpenAiTranscriptionSession(
    () => ({
      url: `${base}/audio/transcriptions`,
      streamingUrl: openAiCompatibleRealtimeUrl(base),
      model: 'm',
      apiKey: '',
      label: 'test'
    }),
    undefined,
    [],
    true
  )
  return { session, uploads, events }
}

const send = (socket: WebSocket, event: object): void => socket.send(JSON.stringify(event))
const second = (): Float32Array => new Float32Array(16_000).fill(0.25)
const appendedBytes = (events: Event[]): number =>
  events.reduce((sum, event) => sum + Buffer.from(event.audio ?? '', 'base64').length, 0)

describe('OpenAiTranscriptionSession streaming', () => {
  afterEach(() => {
    server?.closeAllConnections()
    server?.close()
    vi.restoreAllMocks()
  })

  it('takes the streamed transcript only after all audio, at 24 kHz, without uploading', async () => {
    const { session, uploads, events } = await listen((socket, event) => {
      if (event.type === 'session.update') {
        send(socket, { type: 'session.updated' })
      }
      if (event.type === 'input_audio_buffer.commit') {
        send(socket, {
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'a',
          transcript: 'streamed'
        })
        send(socket, { type: 'input_audio_buffer.committed', item_id: 'a' })
      }
    })
    session.feedAudio(second(), 16_000)
    await vi.waitFor(() => expect(events.length).toBeGreaterThan(1))
    session.feedAudio(second(), 16_000)

    await expect(session.finish()).resolves.toBe('streamed')
    expect(appendedBytes(events)).toBe(2 * 24_000 * 2)
    expect(uploads).toHaveLength(0)
  })

  it.each([
    ['the connection drops', (socket: WebSocket) => socket.terminate()],
    [
      'the server commits on its own',
      (socket: WebSocket) => send(socket, { type: 'input_audio_buffer.committed', item_id: 'a' })
    ]
  ])('uploads the whole recording when %s mid-dictation', async (_name, misbehave) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { session, uploads } = await listen((socket, event) => {
      if (event.type === 'session.update') {
        send(socket, { type: 'session.updated' })
      }
      if (event.type === 'input_audio_buffer.append') {
        misbehave(socket)
      }
    })
    session.feedAudio(second(), 16_000)
    // The stream warns once when it gives up; audio fed after that must still reach the upload.
    await vi.waitFor(() => expect(warn).toHaveBeenCalled())
    session.feedAudio(second(), 16_000)

    await expect(session.finish()).resolves.toBe('uploaded')
    expect(uploads).toHaveLength(1)
    expect(uploads[0]).toBeGreaterThan(2 * 16_000 * 2)
  })

  it('does not upload after a cancel while the server is answering', async () => {
    const { session, uploads, events } = await listen((socket, event) => {
      if (event.type === 'session.update') {
        send(socket, { type: 'session.updated' })
      }
    })
    session.feedAudio(second(), 16_000)
    await vi.waitFor(() => expect(events.length).toBeGreaterThan(1))
    const finished = session.finish()
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('input_audio_buffer.commit'))
    session.cancel()

    await expect(finished).rejects.toThrow()
    expect(uploads).toHaveLength(0)
  })
})
