import { mkdtempSync, rmSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '../../../shared/orca-profiles/constants'
import { ModelManager } from '../../speech/model-manager'
import { setSpeechServiceFactories } from '../../speech/speech-runtime-service'
import { SttService, type SttEventSink } from '../../speech/stt-service'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { RuntimeMobileDictationController } from './runtime-mobile-dictation-controller'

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

it('cancel during finish with a tentative preview skips AI cleanup and returns no text', async () => {
  const cache = mkdtempSync('orca-speech-')
  const unexpected = (): never => {
    throw new Error('Unexpected download or local recognizer')
  }
  const draining = Promise.withResolvers<void>()
  const finishStarted = Promise.withResolvers<void>()
  let activeSink: SttEventSink | undefined
  setSpeechServiceFactories({
    createModelManager: () => new ModelManager(cache, unexpected, async () => true),
    createSttService: (models) => {
      const service = new SttService(models, unexpected)
      vi.spyOn(service, 'startDictation').mockImplementation(async (_modelId, sink) => {
        activeSink = sink
        sink({ type: 'ready' })
      })
      vi.spyOn(service, 'feedAudio').mockImplementation(() => {
        activeSink?.({ type: 'partial', text: 'Tentative preview' })
        return false
      })
      vi.spyOn(service, 'stopDictation').mockImplementation(async (_owner, options) => {
        if (options?.discard) {
          activeSink?.({ type: 'stopped' })
          draining.resolve()
          return
        }
        finishStarted.resolve()
        await draining.promise
      })
      return service
    }
  })
  const store = partialRuntimeStore({
    getSettings: () => ({
      defaultTuiAgent: 'claude',
      voice: {
        ...getDefaultVoiceSettings(),
        enabled: true,
        aiCleanup: true,
        aiCleanupConsentAgent: 'claude'
      }
    })
  })
  const host = new RuntimeMobileDictationController(() => store)
  const dictation = { clientId: 'phone', dictationId: 'rec-1', modelId: 'openai-compatible' }
  let cleanupStarted = false
  try {
    await host.start(dictation)
    const reply = host.feed({ ...dictation, audioBase64: 'AAA=', sampleRate: 16000, seq: 0 })
    expect(reply.text).toBe('Tentative preview')

    const finished = host.finish(dictation, {
      prepareForClaudeLaunch: async () => {
        cleanupStarted = true
        throw new Error('AI cleanup should not run on a canceled finish')
      }
    })
    await finishStarted.promise
    await host.cancel(dictation)

    await expect(finished).rejects.toThrow('dictation_canceled')
    expect(cleanupStarted).toBe(false)
  } finally {
    draining.resolve()
    await host.cancel(dictation)
    setSpeechServiceFactories(null)
    rmSync(cache, { recursive: true, force: true })
  }
})
