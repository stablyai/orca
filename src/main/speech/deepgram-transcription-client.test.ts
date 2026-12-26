import { afterEach, describe, expect, it, vi } from 'vitest'
import { uploadToDeepgram } from './deepgram-transcription-client'

const target = {
  url: 'https://api.deepgram.com/v1/listen',
  model: 'nova-3',
  apiKey: 'test-deepgram-key',
  label: 'Deepgram'
}
const upload = (vocabulary: string[] = []): Promise<string> =>
  uploadToDeepgram(target, new Blob(['wav']), undefined, vocabulary, new AbortController().signal)

describe('uploadToDeepgram', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('detects the language and drops the dictionary Deepgram refuses', async () => {
    const queries: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      queries.push(new URL(url).search)
      return queries.length === 1
        ? new Response('{"err_msg":"Keyterm limit exceeded."}', { status: 400 })
        : new Response('{"results":{"channels":[{"alternatives":[{"transcript":" hola "}]}]}}')
    })
    expect(await upload(['Orca'])).toBe('hola')
    expect(queries).toEqual([
      '?model=nova-3&language=multi&smart_format=true&keyterm=Orca',
      '?model=nova-3&language=multi&smart_format=true'
    ])
  })

  it('turns the dictation settings into query options', async () => {
    let query = ''
    vi.stubGlobal('fetch', async (url: string) => {
      query = new URL(url).search
      return new Response('{"results":{"channels":[{"alternatives":[{"transcript":"ok"}]}]}}')
    })
    const signal = new AbortController().signal
    await uploadToDeepgram(target, new Blob(['wav']), 'es-419', [], signal, {
      removeFillerWords: false,
      deepgramSmartFormat: false,
      deepgramProfanityFilter: true
    })
    expect(query).toBe(
      '?model=nova-3&language=es-419&punctuate=true&filler_words=true&profanity_filter=true'
    )
  })

  it('sends only the dictionary terms that fit', async () => {
    const sent: string[][] = []
    vi.stubGlobal('fetch', async (url: string) => {
      sent.push(new URL(url).searchParams.getAll('keyterm'))
      return new Response('{"results":{"channels":[{"alternatives":[{"transcript":"ok"}]}]}}')
    })
    await upload(Array.from({ length: 20 }, () => '語'.repeat(100)))
    expect(sent.map((terms) => terms.length)).toEqual([4])
  })

  it('never repeats the key in an error', async () => {
    vi.stubGlobal(
      'fetch',
      async () => new Response('{"err_msg":"bad test-deepgram-key"}', { status: 401 })
    )
    await expect(upload()).rejects.toThrow('Deepgram transcription failed: bad [redacted]')
  })
})
