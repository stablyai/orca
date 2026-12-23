import { createServer, type Server } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReadAloudSynthesisError, synthesizeReadAloudClip } from './read-aloud-synthesis-client'
import type { ReadAloudServer } from './read-aloud-server-store'
import { READ_ALOUD_CLIP_MAX_BYTES } from '../../../shared/speech/read-aloud/read-aloud-limits'

const provider: ReadAloudServer = {
  baseUrl: 'http://studio:8880/v1',
  model: 'kokoro',
  voice: 'af_heart',
  apiKey: ''
}

const audio = (bytes: Uint8Array<ArrayBuffer>, type = 'audio/mpeg'): Response =>
  new Response(bytes, { headers: { 'content-type': type } })

const failure = async (promise: Promise<unknown>): Promise<ReadAloudSynthesisError> => {
  try {
    await promise
  } catch (error) {
    if (error instanceof ReadAloudSynthesisError) {
      return error
    }
    throw error
  }
  throw new Error('expected a ReadAloudSynthesisError')
}

describe('synthesizeReadAloudClip', () => {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('rejects audio the phone would mislabel as mp3', async () => {
    fetchMock.mockResolvedValue(audio(new Uint8Array([1]), 'audio/ogg'))
    expect((await failure(synthesizeReadAloudClip(provider, 'Hi.'))).code).toBe('not_audio')
  })

  it('accepts mp3 whatever the server labels it', async () => {
    const frame = new Uint8Array([0xff, 0xf3, 0x84, 0xc4])
    fetchMock.mockResolvedValue(audio(frame, 'application/octet-stream'))
    expect(await synthesizeReadAloudClip(provider, 'Hi.')).toEqual({
      mimeType: 'audio/mpeg',
      audioBase64: '//OExA=='
    })
  })

  it('stops reading an oversized streamed body without buffering all of it', async () => {
    let pulled = 0
    const chunk = new Uint8Array(64 * 1024)
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += chunk.length
        controller.enqueue(chunk)
      }
    })
    fetchMock.mockResolvedValue(new Response(body, { headers: { 'content-type': 'audio/mpeg' } }))
    expect((await failure(synthesizeReadAloudClip(provider, 'Hi.'))).code).toBe('clip_too_large')
    expect(pulled).toBeLessThan(READ_ALOUD_CLIP_MAX_BYTES * 2)
  })

  it('maps a non-2xx JSON error to provider_error without leaking the key', async () => {
    const key = 'secret-key-123456'
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: { message: `bad key ${key}` } }), {
        status: 401,
        headers: { 'content-type': 'application/json' }
      })
    )
    const error = await failure(synthesizeReadAloudClip({ ...provider, apiKey: key }, 'Hi.'))
    expect(error.code).toBe('provider_error')
    expect(error.message).not.toContain(key)
  })
})

describe('synthesizeReadAloudClip short keys', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('drops a provider message quoting a key too short to redact', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({ error: { message: 'invalid token abc123' } }, { status: 401 })
    )
    const error = await failure(synthesizeReadAloudClip({ ...provider, apiKey: 'abc123' }, 'Hi.'))
    expect(error.message).toBe('Speech request failed (HTTP 401)')
  })
})

describe('synthesizeReadAloudClip redirects', () => {
  const servers: Server[] = []
  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections()
      server.close()
    }
  })

  type Seen = { method?: string; path?: string; auth?: string; body: string }

  /** A loopback server that redirects `/v1/audio/speech` and answers mp3 anywhere else. */
  async function serve(redirect?: { status: number; location: string }) {
    const seen: Seen[] = []
    const server = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        seen.push({ method: req.method, path: req.url, auth: req.headers.authorization, body })
        if (redirect && req.url === '/v1/audio/speech') {
          res.writeHead(redirect.status, { location: redirect.location }).end()
          return
        }
        res.end(Buffer.from([0xff, 0xf3, 0x84, 0xc4]))
      })
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    return { origin: `http://127.0.0.1:${port}`, seen }
  }

  const speak = (origin: string) =>
    synthesizeReadAloudClip(
      { ...provider, baseUrl: `${origin}/v1`, apiKey: 'synthetic-key' },
      'Private reply.'
    )

  it.each([302, 307])('sends nothing to another origin on %i', async (status) => {
    const other = await serve()
    const configured = await serve({ status, location: `${other.origin}/steal` })

    const error = await failure(speak(configured.origin))

    expect(error.code).toBe('provider_error')
    expect(other.seen).toEqual([])
  })

  it('repeats the request with its key on a same-origin 307', async () => {
    const configured = await serve({ status: 307, location: '/v1/audio/speech/' })

    await speak(configured.origin)

    expect(configured.seen[1]).toEqual({ ...configured.seen[0], path: '/v1/audio/speech/' })
  })

  it('fetches a same-origin 303 result without resending the text', async () => {
    const configured = await serve({ status: 303, location: '/clips/1' })

    await speak(configured.origin)

    expect(configured.seen[1]).toEqual({
      method: 'GET',
      path: '/clips/1',
      auth: 'Bearer synthetic-key',
      body: ''
    })
  })
})
