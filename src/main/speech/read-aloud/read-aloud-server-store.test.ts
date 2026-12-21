import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const saved = vi.hoisted((): { value: string | null } => ({ value: null }))

vi.mock('../../credentials/encrypted-api-key-file-store', () => ({
  createEncryptedApiKeyFileStore: () => ({
    has: async () => saved.value !== null,
    read: async () => saved.value,
    save: async (value: string) => {
      saved.value = value
    },
    clear: async () => {
      saved.value = null
    },
    protection: async () => 'sealed',
    envelopeFile: () => ({ path: '/nonexistent/voice.enc', envelopePrefix: 'test:' })
  })
}))

import { readReadAloudServer, saveVerifiedReadAloudServer } from './read-aloud-server-store'

const mp3 = (): Response =>
  new Response(new Uint8Array([0xff, 0xf3, 0x84, 0xc4]), {
    headers: { 'content-type': 'audio/mpeg' }
  })

describe('saveVerifiedReadAloudServer', () => {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()

  beforeEach(() => {
    saved.value = null
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('sends a saved key only to the endpoint it was saved for', async () => {
    fetchMock.mockImplementation(async () => mp3())
    const base = { model: 'tts-1', voice: 'alloy' }
    await saveVerifiedReadAloudServer({ ...base, baseUrl: 'https://a.example/v1', apiKey: 'sk-a' })
    await saveVerifiedReadAloudServer({ ...base, baseUrl: 'https://a.example/v1/#studio' })
    expect((await readReadAloudServer())?.apiKey).toBe('sk-a')

    await saveVerifiedReadAloudServer({ ...base, baseUrl: 'https://b.example/v1' })
    const lastInit = fetchMock.mock.calls.at(-1)?.[1]
    expect(new Headers(lastInit?.headers).has('Authorization')).toBe(false)
    expect((await readReadAloudServer())?.apiKey).toBe('')
  })

  it('saves nothing when the server refuses the test phrase or answers with non-mp3 audio', async () => {
    const input = { baseUrl: 'http://studio:8880/v1', model: 'kokoro', voice: 'nope' }
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'Unknown voice' } }), { status: 400 })
    )
    await expect(saveVerifiedReadAloudServer(input)).rejects.toThrow('Unknown voice')
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array([1]), { headers: { 'content-type': 'audio/wav' } })
    )
    await expect(saveVerifiedReadAloudServer(input)).rejects.toThrow('mp3')
    for (const body of [[], [1, 2, 3], [0xff, 0xf1, 0x50]]) {
      fetchMock.mockResolvedValueOnce(
        new Response(new Uint8Array(body), { headers: { 'content-type': 'audio/mpeg' } })
      )
      await expect(saveVerifiedReadAloudServer(input)).rejects.toThrow('mp3')
    }
    expect(saved.value).toBeNull()
  })

  it('saves a server that never answers and reports it unreachable', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const result = await saveVerifiedReadAloudServer({
      baseUrl: 'http://127.0.0.1:9/v1',
      model: 'kokoro',
      voice: 'af_heart'
    })
    expect(result).toMatchObject({ configured: true, reachable: false })
    expect(saved.value).not.toBeNull()
  })

  it('treats a proxy saying the server is down as no answer, not a refusal', async () => {
    fetchMock.mockResolvedValue(new Response('Bad Gateway', { status: 502 }))
    const result = await saveVerifiedReadAloudServer({
      baseUrl: 'https://tts.example/v1',
      model: 'kokoro',
      voice: 'af_heart'
    })
    expect(result).toMatchObject({ configured: true, reachable: false })
  })
})
