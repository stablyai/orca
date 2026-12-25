import { mkdtempSync, rmSync } from 'node:fs'
import { expect, it } from 'vitest'
import { getDefaultVoiceSettings } from '../../../shared/orca-profiles/constants'
import { ModelManager } from '../../speech/model-manager'
import { setSpeechServiceFactories } from '../../speech/speech-runtime-service'
import { SttService } from '../../speech/stt-service'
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
