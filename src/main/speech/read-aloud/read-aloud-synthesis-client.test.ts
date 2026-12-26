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
