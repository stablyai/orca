import { mkdtempSync, rmSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'
import { resolveCloudTranscriptionTarget } from './cloud-transcription-target'
import { saveVerifiedGrokSpeechProvider } from './grok-speech-provider-verification'
import { OpenAiTranscriptionSession } from './openai-transcription-client'

const { home, fetch } = vi.hoisted(() => ({ home: { path: '' }, fetch: vi.fn() }))

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  homedir: () => home.path
}))
vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch }) }))

const KEY = 'test-key-0123456789'

beforeEach(() => {
  home.path = mkdtempSync(join(tmpdir(), 'orca-grok-speech-'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' }),
    encryptString: (value) => Buffer.from(Buffer.from(value).toReversed()),
    decryptString: (value) => Buffer.from(value.toReversed()).toString()
  })
})

afterEach(() => {
  fetch.mockReset()
  _resetSecretStoreForTests()
  rmSync(home.path, { recursive: true, force: true })
})

async function saveProvider(overrides: { baseUrl?: string; model?: string } = {}): Promise<void> {
  // The key check carries no audio, which xAI answers with 400.
  fetch.mockResolvedValueOnce(Response.json({ error: 'Missing file or url' }, { status: 400 }))
  await saveVerifiedGrokSpeechProvider({ baseUrl: '', model: '', apiKey: KEY, ...overrides })
  fetch.mockClear()
}

function dictate(language?: string, vocabulary: string[] = []): Promise<string> {
  const session = new OpenAiTranscriptionSession(
    () => resolveCloudTranscriptionTarget('grok'),
    language,
    vocabulary
  )
  session.feedAudio(new Float32Array(160), 16_000)
  return session.finish()
}

async function dictationError(answer: () => Promise<Response>): Promise<string> {
  fetch.mockImplementationOnce(answer)
  const message = await dictate().then(
    () => 'no error',
    (error: Error) => error.message
  )
  expect(message).not.toContain(KEY)
  return message
}

describe('Grok transcription request', () => {
  it('posts xAI’s form to /v1/stt with the file last', async () => {
    await saveProvider()
    fetch.mockResolvedValueOnce(Response.json({ text: 'ok', language: 'nb', duration: 0.01 }))
    await dictate('no', ['Orca', ' xterm.js '])

    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('https://api.grok.com/v1/stt')
    expect(init.method).toBe('POST')
    expect(init.redirect).toBe('error')
    expect(init.headers).toEqual({ Authorization: `Bearer ${KEY}` })
    const fields = [...init.body.entries()].map(([name, value]) => [
      name,
      value instanceof File ? `${value.name} ${value.type} ${value.size}` : value
    ])
    expect(fields).toEqual([
      ['model', 'grok-voice-transcribe-2.0'],
      ['language', 'nb'],
      ['format', 'true'],
      ['keyterm', 'Orca'],
      ['keyterm', 'xterm.js'],
      ['file', 'dictation.wav audio/wav 364']
    ])
  })

  it('lets xAI detect the language, without the format field that needs one', async () => {
    await saveProvider()
    fetch.mockResolvedValueOnce(Response.json({ text: 'ok' }))
    await dictate()

    expect([...fetch.mock.calls[0][1].body.keys()]).toEqual(['model', 'file'])
  })

  it('keeps the first 100 terms of up to 50 characters', async () => {
    await saveProvider()
    fetch.mockResolvedValueOnce(Response.json({ text: 'ok' }))
    const terms = Array.from({ length: 120 }, (_, index) => `term-${index}`)
    await dictate('en', ['a'.repeat(51), 'b'.repeat(50), '  ', ...terms])

    const keyterms = fetch.mock.calls[0][1].body.getAll('keyterm')
    expect(keyterms).toHaveLength(100)
    expect(keyterms[0]).toBe('b'.repeat(50))
    expect(keyterms[99]).toBe('term-98')
  })
})

describe('Grok transcription response', () => {
  it('returns the text of the documented response', async () => {
    await saveProvider()
    fetch.mockResolvedValueOnce(
      Response.json({
        text: ' The balance is $167,983.15. ',
        language: 'en',
        duration: 3.45,
        words: [{ text: 'The', start: 0.24, end: 0.48 }]
      })
    )
    expect(await dictate('en')).toBe('The balance is $167,983.15.')
  })

  it('reports a success without a transcript', async () => {
    await saveProvider()
    expect(await dictationError(async () => Response.json({ duration: 1 }))).toBe(
      'xAI transcription response did not include text'
    )
  })
})

describe('Grok transcription errors', () => {
  const rejected = 'xAI rejected the API key. Copy a current one from console.x.ai.'

  it('names a rejected key, whether xAI answers 401 or 400', async () => {
    await saveProvider()
    expect(await dictationError(async () => new Response('', { status: 401 }))).toBe(rejected)
    expect(
      await dictationError(async () =>
        Response.json({ error: `Incorrect API key provided: ${KEY}` }, { status: 400 })
      )
    ).toBe(rejected)
  })

  it('names an unknown model', async () => {
    await saveProvider({ model: 'grok-stt' })
    expect(await dictationError(async () => new Response('', { status: 404 }))).toBe(
      'xAI has no speech model named "grok-stt". Check the model name.'
    )
  })

  it('names the host it could not reach', async () => {
    await saveProvider()
    expect(
      await dictationError(async () => {
        throw new TypeError(`fetch failed for Bearer ${KEY}`)
      })
    ).toBe('Could not reach api.grok.com. Check your internet connection and try again.')
  })

  it('redacts the key from any other error xAI returns', async () => {
    await saveProvider()
    expect(
      await dictationError(async () =>
        Response.json({ error: { message: `Bad audio for ${KEY}` } }, { status: 422 })
      )
    ).toBe('xAI transcription failed: Bad audio for [redacted]')
  })
})

describe('saveVerifiedGrokSpeechProvider', () => {
  it('saves nothing when xAI rejects the key', async () => {
    fetch.mockResolvedValueOnce(new Response('', { status: 401 }))
    await expect(
      saveVerifiedGrokSpeechProvider({ baseUrl: '', model: '', apiKey: KEY })
    ).rejects.toThrow('xAI rejected the API key')
    await expect(resolveCloudTranscriptionTarget('grok')).rejects.toThrow(
      'Grok speech-to-text is not set up'
    )
  })

  it('never sends the saved key to a different host', async () => {
    await saveProvider()
    await expect(
      saveVerifiedGrokSpeechProvider({ baseUrl: 'https://proxy.example', model: '', apiKey: '' })
    ).rejects.toThrow('Enter your xAI API key')
    expect(fetch).not.toHaveBeenCalled()
  })
})
