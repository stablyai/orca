import { mkdtempSync, rmSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { getDefaultVoiceSettings } from '../../../shared/orca-profiles/constants'
import { ModelManager } from '../../speech/model-manager'
import { setSpeechServiceFactories } from '../../speech/speech-runtime-service'
import { SttService } from '../../speech/stt-service'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { RuntimeMobileDictationController } from './runtime-mobile-dictation-controller'

const provider = vi.hoisted(() => ({ baseUrl: '', model: 'local', apiKey: '' }))
vi.mock('../../speech/openai-compatible-speech-provider-store', async (original) => ({
  ...(await original<object>()),
  readOpenAiCompatibleSpeechProvider: async () => provider
}))

it('a late model check cannot discard the next phone recording', async () => {
  // Keep the path ASCII so Windows cannot redirect a temporary model to ProgramData.
  const cache = mkdtempSync('orca-speech-')
  const ready = Promise.withResolvers<boolean>()
  const unexpected = (): never => {
    throw new Error('Unexpected download or local recognizer')
  }
  setSpeechServiceFactories({
    createModelManager: () =>
      new ModelManager(cache, unexpected, async (provider) =>
        provider === 'openai' ? ready.promise : true
      ),
    createSttService: (models) => new SttService(models, unexpected)
  })
  const store = partialRuntimeStore({
    getSettings: () => ({ voice: { ...getDefaultVoiceSettings(), enabled: true } })
  })
  const host = new RuntimeMobileDictationController(() => store)
  const first = { clientId: 'phone', dictationId: 'first', modelId: 'openai-gpt-transcribe' }
  const next = { clientId: 'phone', dictationId: 'next', modelId: 'openai-compatible' }
  try {
    const retired = expect(host.start(first)).rejects.toThrow('dictation_canceled')
    await host.start(next)
    ready.resolve(true)
    await retired
    expect(host.feed({ ...next, audioBase64: 'AAA=', sampleRate: 16000 }).dictationId).toBe('next')
  } finally {
    ready.resolve(true)
    await host.cancel(first)
    await host.cancel(next)
    setSpeechServiceFactories(null)
    rmSync(cache, { recursive: true, force: true })
  }
})

it('a phone gets streamed words in its chunk replies, and only the final text at the end', async () => {
  const cache = mkdtempSync('orca-speech-')
  const unexpected = (): never => {
    throw new Error('Unexpected download or local recognizer')
  }
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise((resolve) => server.once('listening', resolve))
  const address = server.address()
  provider.baseUrl = `http://127.0.0.1:${typeof address === 'object' ? address?.port : 0}/v1`
  server.on('connection', (socket) => {
    const send = (event: object): void => socket.send(JSON.stringify(event))
    const transcription = 'conversation.item.input_audio_transcription'
    socket.on('message', (data) => {
      const { type } = JSON.parse(String(data))
      if (type === 'transcription_session.update') {
        send({ type: 'transcription_session.updated' })
      } else if (type === 'input_audio_buffer.append') {
        send({ type: `${transcription}.delta`, item_id: 'a', text: 'these words get dropped' })
      } else {
        send({ type: 'input_audio_buffer.committed', item_id: 'a' })
        send({ type: `${transcription}.completed`, item_id: 'a', transcript: '' })
      }
    })
    send({ type: 'transcription_session.created' })
  })
  setSpeechServiceFactories({
    createModelManager: () => new ModelManager(cache, unexpected, async () => true),
    createSttService: (models) => new SttService(models, unexpected)
  })
  const store = partialRuntimeStore({
    getSettings: () => ({ voice: { ...getDefaultVoiceSettings(), enabled: true } })
  })
  const host = new RuntimeMobileDictationController(() => store)
  const phone = { clientId: 'phone', dictationId: 'live' }
  try {
    await host.start({ ...phone, modelId: 'openai-compatible' })
    const reply = await vi.waitUntil(() => {
      const chunk = host.feed({ ...phone, audioBase64: 'AAA=', sampleRate: 16000 })
      return chunk.text ? chunk : null
    })
    expect(reply).toMatchObject({
      committed: '',
      tentative: 'these words get dropped',
      text: 'these words get dropped'
    })
    expect(await host.finish(phone)).toEqual({ dictationId: 'live', text: '' })
  } finally {
    await host.cancel(phone)
    server.clients.forEach((client) => client.terminate())
    server.close()
    setSpeechServiceFactories(null)
    rmSync(cache, { recursive: true, force: true })
  }
})
