import { mkdtempSync, rmSync } from 'node:fs'
import { expect, it } from 'vitest'
import { getDefaultVoiceSettings } from '../../../shared/orca-profiles/constants'
import type { DictationTerm } from '#shared/speech/dictation/dictation-dictionary'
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

it('canceling during vocabulary resolution prevents registering a stale session', async () => {
  const cache = mkdtempSync('orca-speech-cancel-')
  const vocabEntered = Promise.withResolvers<void>()
  const vocab = Promise.withResolvers<DictationTerm[]>()
  const unexpected = (): never => {
    throw new Error('Unexpected download or local recognizer')
  }
  setSpeechServiceFactories({
    createModelManager: () => new ModelManager(cache, unexpected, async () => true),
    createSttService: (models) => new SttService(models, unexpected)
  })
  const store = partialRuntimeStore({
    getSettings: () => ({ voice: { ...getDefaultVoiceSettings(), enabled: true } })
  })
  const host = new RuntimeMobileDictationController(
    () => store,
    () => {
      vocabEntered.resolve()
      return vocab.promise
    }
  )
  const attempt = {
    clientId: 'phone',
    dictationId: 'cancel-during-vocab',
    modelId: 'openai-gpt-transcribe'
  }
  try {
    const startPromise = expect(host.start(attempt)).rejects.toThrow('dictation_canceled')
    await vocabEntered.promise
    await host.cancel(attempt)
    vocab.resolve([{ term: 'PitchLimit', heardAs: 'pitch limit', hint: true }])
    await startPromise
    expect(() => host.feed({ ...attempt, audioBase64: 'AAA=', sampleRate: 16000 })).toThrow(
      'dictation_stream_not_started'
    )
  } finally {
    vocab.resolve([])
    await host.cancel(attempt)
    setSpeechServiceFactories(null)
    rmSync(cache, { recursive: true, force: true })
  }
})

it('a slower start blocked on vocabulary resolution cannot overwrite a newer active session', async () => {
  const cache = mkdtempSync('orca-speech-race-')
  const slowVocabEntered = Promise.withResolvers<void>()
  const slowVocab = Promise.withResolvers<DictationTerm[]>()
  const unexpected = (): never => {
    throw new Error('Unexpected download or local recognizer')
  }
  setSpeechServiceFactories({
    createModelManager: () => new ModelManager(cache, unexpected, async () => true),
    createSttService: (models) => new SttService(models, unexpected)
  })
  const store = partialRuntimeStore({
    getSettings: () => ({ voice: { ...getDefaultVoiceSettings(), enabled: true } })
  })
  const host = new RuntimeMobileDictationController(
    () => store,
    (_store, worktreeId) => {
      if (worktreeId === 'wt-slow') {
        slowVocabEntered.resolve()
        return slowVocab.promise
      }
      return Promise.resolve([])
    }
  )
  const slow = {
    clientId: 'phone',
    dictationId: 'slow-a',
    modelId: 'openai-gpt-transcribe',
    worktreeId: 'wt-slow'
  }
  const fast = {
    clientId: 'phone',
    dictationId: 'fast-b',
    modelId: 'openai-compatible',
    worktreeId: 'wt-fast'
  }
  try {
    const slowOutcome = expect(host.start(slow)).rejects.toThrow('dictation_canceled')
    await slowVocabEntered.promise
    await host.start(fast)
    slowVocab.resolve([{ term: 'StaleSymbol', heardAs: 'stale symbol', hint: true }])
    await slowOutcome
    expect(host.feed({ ...fast, audioBase64: 'AAA=', sampleRate: 16000 }).dictationId).toBe(
      'fast-b'
    )
  } finally {
    slowVocab.resolve([])
    await host.cancel(slow)
    await host.cancel(fast)
    setSpeechServiceFactories(null)
    rmSync(cache, { recursive: true, force: true })
  }
})
