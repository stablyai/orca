import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { ModelManager } from './model-manager'
import { SttService, type SttEvent } from './stt-service'

vi.mock('./cloud-transcription-target', () => ({
  hasCloudSpeechCredentials: async () => true,
  resolveCloudTranscriptionTarget: async () => ({
    url: 'https://speech.example.test/transcriptions',
    model: 'gpt-transcribe',
    apiKey: '',
    label: 'Test'
  })
}))

afterEach(() => setMainHttpClient(null))

function unavailable(): Response {
  return Response.json({ error: { message: 'Unavailable' } }, { status: 503 })
}

function createService(): SttService {
  const dir = mkdtempSync(join(tmpdir(), 'orca-dictation-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const localOnly = (): never => {
    throw new Error('Cloud dictation needs no local model')
  }
  return new SttService(new ModelManager(dir, localOnly), localOnly)
}

it.each(['pending', 'successful', 'failed'])(
  'discard after Finish only reports stopped for a %s cloud request',
  async (request) => {
    const started = Promise.withResolvers<AbortSignal | null | undefined>()
    const reply = Promise.withResolvers<Response>()
    setMainHttpClient({
      fetch: (_url, init) => {
        started.resolve(init?.signal)
        return reply.promise
      },
      proxySession: () => null
    })
    const service = createService()
    const events: SttEvent[] = []
    await service.startDictation('openai-gpt-transcribe', (event) => events.push(event))
    service.feedAudio(new Float32Array(160), 16000)
    const finish = service.stopDictation()
    const signal = await Promise.race([started.promise, finish])
    if (!signal) {
      throw new Error('Expected a cancellable cloud upload')
    }
    if (request !== 'pending') {
      reply.resolve(
        request === 'successful' ? Response.json({ text: 'discard me' }) : unavailable()
      )
    }
    const cancel = service.stopDictation('desktop', { discard: true })
    if (request === 'pending') {
      reply.reject(signal.reason)
    }
    await Promise.all([finish, cancel])
    expect(signal.aborted).toBe(true)
    expect(events).toEqual([{ type: 'ready' }, { type: 'stopped' }])
    await service.prepareModelForDeletion('openai-gpt-transcribe')
  }
)

it('still delivers the result or error when cloud dictation finishes normally', async () => {
  const service = createService()
  const events: SttEvent[] = []
  for (const response of [Response.json({ text: 'keep me' }), unavailable()]) {
    setMainHttpClient({ fetch: async () => response, proxySession: () => null })
    await service.startDictation('openai-gpt-transcribe', (event) => events.push(event))
    service.feedAudio(new Float32Array(160), 16000)
    await service.stopDictation()
  }
  expect(events).toEqual([
    { type: 'ready' },
    { type: 'final', text: 'keep me' },
    { type: 'stopped' },
    { type: 'ready' },
    { type: 'error', error: expect.stringContaining('Unavailable') },
    { type: 'stopped' }
  ])
})
