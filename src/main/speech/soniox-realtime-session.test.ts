import type { AddressInfo } from 'node:net'
import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'

function rawDataToUtf8(data: RawData): string {
  if (Buffer.isBuffer(data)) {
    return data.toString('utf8')
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString('utf8')
  }
  return Buffer.from(data).toString('utf8')
}
import { verifySonioxSpeechApiKey } from './soniox-key-verification'
import { SonioxRealtimeSession } from './soniox-realtime-session'
import type { SttEvent } from './stt-service'

const servers: { close: () => Promise<void> }[] = []

function boundPort(address: string | AddressInfo | null): number {
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP address info')
  }
  return address.port
}

async function startMockSonioxServer(
  onConnection: (ws: WebSocket, authHeader: string | undefined) => void
): Promise<string> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise<void>((resolve) => wss.once('listening', resolve))
  wss.on('connection', (ws, req) => onConnection(ws, req.headers.authorization))
  servers.push({
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of wss.clients) {
          client.terminate()
        }
        wss.close(() => resolve())
      })
  })
  return `ws://127.0.0.1:${boundPort(wss.address())}`
}

async function startRefusingUpgradeServer(statusCode: number): Promise<string> {
  const server = createServer((_req, res) => {
    res.writeHead(statusCode)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push({ close: () => new Promise<void>((resolve) => server.close(() => resolve())) })
  return `ws://127.0.0.1:${boundPort(server.address())}`
}

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.close()
  }
})

describe('SonioxRealtimeSession', () => {
  it('authenticates via header, streams config + PCM16, commits <end> phrases, and resolves remaining text on finish', async () => {
    let seenAuth: string | undefined
    let seenConfig: unknown
    let audioBytes = 0
    const url = await startMockSonioxServer((ws, auth) => {
      seenAuth = auth
      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          audioBytes += Buffer.isBuffer(data) ? data.byteLength : 0
          return
        }
        const text = rawDataToUtf8(data)
        if (!seenConfig) {
          seenConfig = JSON.parse(text)
          ws.send(
            JSON.stringify({
              tokens: [
                { text: 'Xin', is_final: true },
                { text: ' chào', is_final: false }
              ]
            })
          )
          ws.send(
            JSON.stringify({
              tokens: [
                { text: ' chào', is_final: true },
                { text: '<end>', is_final: true },
                { text: 'Orca', is_final: true },
                { text: '<fin>', is_final: true }
              ]
            })
          )
          return
        }
        if (text === '') {
          ws.send(
            JSON.stringify({
              tokens: [{ text: ' works', is_final: true }],
              finished: true
            })
          )
        }
      })
    })

    const events: SttEvent[] = []
    const failures: string[] = []
    const midStreamCommitted = Promise.withResolvers<void>()
    const session = new SonioxRealtimeSession({
      readApiKey: async () => 'soniox-secret-token-1234',
      language: 'vi',
      terms: ['Orca', 'Tailscale'],
      sink: (event) => {
        events.push(event)
        if (event.type === 'partial' && event.text === 'Orca') {
          midStreamCommitted.resolve()
        }
      },
      onFailure: (error) => failures.push(error),
      url
    })

    await session.start()
    // Queue audio during cold connect at 48 kHz; 480 samples resample to 160 samples (320 PCM16 bytes).
    session.feedAudio(new Float32Array(480).fill(0.5), 48_000)
    await midStreamCommitted.promise

    const remaining = await session.finish()
    expect(remaining).toBe('Orca works')
    expect(failures).toEqual([])
    expect(seenAuth).toBe('Bearer soniox-secret-token-1234')
    expect(seenConfig).toEqual({
      model: 'stt-rt-v6',
      audio_format: 'pcm_s16le',
      sample_rate: 16_000,
      num_channels: 1,
      enable_endpoint_detection: true,
      enable_language_identification: true,
      language_hints: ['vi'],
      context: { terms: ['Orca', 'Tailscale'] }
    })
    expect(seenConfig).not.toHaveProperty('api_key')
    expect(seenConfig).not.toHaveProperty('translation')
    expect(audioBytes).toBe(320)
    expect(events).toEqual([
      { type: 'partial', text: 'Xin chào' },
      { type: 'final', text: 'Xin chào' },
      { type: 'partial', text: 'Orca' }
    ])
  })

  it('commits already-finalized words and redacts the API key when Soniox errors mid-stream', async () => {
    const secret = 'soniox-live-secret-9999'
    const url = await startMockSonioxServer((ws) => {
      ws.once('message', () => {
        ws.send(JSON.stringify({ tokens: [{ text: 'Saved words', is_final: true }] }))
        ws.send(
          JSON.stringify({
            error_code: 401,
            error_message: `Unauthorized key ${secret} with Bearer ${secret}`
          })
        )
      })
    })

    const events: SttEvent[] = []
    let failedWith: string | undefined
    const failed = Promise.withResolvers<void>()
    const session = new SonioxRealtimeSession({
      readApiKey: async () => secret,
      sink: (event) => events.push(event),
      onFailure: (error) => {
        failedWith = error
        failed.resolve()
      },
      url
    })

    await session.start()
    session.feedAudio(new Float32Array(160), 16_000)
    await failed.promise

    expect(events).toEqual([
      { type: 'partial', text: 'Saved words' },
      { type: 'final', text: 'Saved words' }
    ])
    expect(failedWith).toBe('Unauthorized key [redacted] with Bearer [redacted]')
    expect(failedWith).not.toContain(secret)
  })

  it('cancel drops an in-flight finish cleanly without reporting an error', async () => {
    const url = await startMockSonioxServer(() => {
      // Hold connection open without answering finish.
    })

    const failures: string[] = []
    const session = new SonioxRealtimeSession({
      readApiKey: async () => 'soniox-cancel-key-1234',
      sink: () => undefined,
      onFailure: (error) => failures.push(error),
      url
    })

    await session.start()
    session.feedAudio(new Float32Array(160), 16_000)
    const finishing = session.finish()
    session.cancel()

    expect(await finishing).toBe('')
    expect(failures).toEqual([])
  })
})

describe('verifySonioxSpeechApiKey', () => {
  it('accepts a valid key after receiving finished: true', async () => {
    const frames: (string | number)[] = []
    const url = await startMockSonioxServer((ws) => {
      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          frames.push(Buffer.isBuffer(data) ? data.byteLength : 0)
          return
        }
        const text = rawDataToUtf8(data)
        frames.push(text === '' ? 'END' : 'CONFIG')
        if (text === '') {
          ws.send(JSON.stringify({ tokens: [], finished: true }))
        }
      })
    })

    await expect(verifySonioxSpeechApiKey('valid-soniox-key-1234', url)).resolves.toBeUndefined()
    expect(frames).toEqual(['CONFIG', 3200, 'END'])
  })

  it('rejects 401/402/403 key refusals with redacted errors and allows saving when offline', async () => {
    const secret = 'soniox-bad-key-5678'
    const jsonRefusalUrl = await startMockSonioxServer((ws) => {
      ws.once('message', () => {
        ws.send(JSON.stringify({ error_code: 403, error_message: `Denied key ${secret}` }))
      })
    })
    await expect(verifySonioxSpeechApiKey(secret, jsonRefusalUrl)).rejects.toThrow(
      'Denied key [redacted]'
    )

    const httpRefusalUrl = await startRefusingUpgradeServer(402)
    await expect(verifySonioxSpeechApiKey(secret, httpRefusalUrl)).rejects.toThrow(
      'Soniox account has insufficient balance or quota.'
    )

    // Unreachable local port simulates offline saving, which should not block the user.
    const probe = createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const port = boundPort(probe.address())
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    await expect(
      verifySonioxSpeechApiKey(secret, `ws://127.0.0.1:${port}`)
    ).resolves.toBeUndefined()
  })
})
