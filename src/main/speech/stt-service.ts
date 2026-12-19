import type { MessagePortMain } from 'electron'
import {
  dictationVocabulary,
  type DictationTerm
} from '../../shared/speech/dictation/dictation-dictionary'
import {
  createDictationTextPipeline,
  dictationOutputsTraditionalChinese,
  type DictationTextSettings
} from '../../shared/speech/dictation/dictation-text-pipeline'
import { loadTraditionalChineseConverter } from '../../shared/speech/dictation/dictation-traditional-chinese'
import { getCatalogModel } from './model-catalog'
import type { ModelManager } from './model-manager'
import { sileroVadLanded } from './speech-vad-model'
import type { SpawnSttWorkerProcess } from './stt-worker-process'
import { prewarmSttModel } from './stt-session-prewarm'
import { startSttDictation } from './stt-session-start'
import { createSttSessionState, sttEngineUsers, type SttSessionState } from './stt-session-state'
import {
  prepareSttModelForDeletion,
  scheduleSttIdleTeardown,
  stopSttDictation,
  teardownIdleSttEngine
} from './stt-session-stop'

export type SttEvent =
  | { type: 'ready' }
  | { type: 'partial'; text?: string }
  | { type: 'final'; text?: string }
  /** Speech was heard whose text hasn't arrived yet; only from pause-cut on-device models. */
  | { type: 'speech-pending'; pending: boolean }
  | { type: 'stopped' }
  | { type: 'error'; error?: string }

export type SttEventSink = (event: SttEvent) => void

// Cleaned once here, so every route the host transcribes for gets the same text.
function cleanTranscriptEvents(sink: SttEventSink, clean: (text: string) => string): SttEventSink {
  return (event) =>
    sink(
      event.type === 'partial' || event.type === 'final'
        ? { ...event, text: event.text && clean(event.text) }
        : event
    )
}

// Holds events, in order, until the cleaner is ready; the first dictation loads the Chinese tables.
function cleanTranscriptEventsOnceReady(
  sink: SttEventSink,
  ready: Promise<((text: string) => string) | null>
): SttEventSink {
  let deliver: SttEventSink | null = null
  const held: SttEvent[] = []
  void ready.then((clean) => {
    deliver = clean ? cleanTranscriptEvents(sink, clean) : sink
    for (const event of held.splice(0)) {
      deliver(event)
    }
  })
  return (event) => (deliver ? deliver(event) : void held.push(event))
}

export class SttService {
  private readonly state: SttSessionState

  constructor(modelManager: ModelManager, spawnWorker: SpawnSttWorkerProcess) {
    this.state = createSttSessionState(modelManager, spawnWorker)
    modelManager.setProgressCallback((modelId) => {
      if (sileroVadLanded(modelManager, modelId)) {
        void this.reloadForVad()
      }
    })
  }

  /** A recognizer loaded before the VAD landed cuts text only at stop; reload it once no dictation uses it. */
  private async reloadForVad(): Promise<void> {
    const engine = this.state.engine
    if (!engine || engine.retired || engine.vadModelPath) {
      return
    }
    const { modelId, language } = engine
    const unloaded = this.unloadModelWhenIdle()
    const generation = this.state.prewarmGeneration
    await unloaded
    // A newer pre-warm or a dictation took over; loading is theirs now.
    if (this.state.prewarmGeneration === generation && !this.state.engine) {
      await this.prewarm(modelId, language)
    }
  }

  /** `terms`: the dictionary for where this dictation goes, repo terms first (dictationTermsFor). */
  startDictation(
    modelId: string,
    sink: SttEventSink,
    terms: readonly DictationTerm[] = [],
    owner = 'desktop',
    voice?: Partial<DictationTextSettings>
  ): Promise<void> {
    const model = getCatalogModel(modelId)
    const clean = createDictationTextPipeline(model, voice, terms)
    const cleanedSink = dictationOutputsTraditionalChinese(model, voice)
      ? cleanTranscriptEventsOnceReady(
          sink,
          loadTraditionalChineseConverter().then(
            (toTraditional) => createDictationTextPipeline(model, voice, terms, toTraditional),
            (error: unknown) => {
              console.warn('[speech] Traditional Chinese conversion unavailable:', error)
              return clean
            }
          )
        )
      : clean
        ? cleanTranscriptEvents(sink, clean)
        : sink
    return startSttDictation(
      this.state,
      modelId,
      cleanedSink,
      dictationVocabulary(terms),
      owner,
      voice?.dictationLanguage
    )
  }

  feedAudio(samples: Float32Array, sampleRate: number, owner = 'desktop'): boolean {
    const session = this.state.sessions.get(owner)
    if (!session || session.phase === 'stopping') {
      return false
    }
    if (session.cloud) {
      return session.cloud.feedAudio(samples, sampleRate)
    }
    // postMessage copies the whole backing buffer, not just this view.
    const whole = samples.byteOffset === 0 && samples.byteLength === samples.buffer.byteLength
    session.engine?.worker.postMessage({
      type: 'feed',
      streamId: session.streamId,
      samples: whole ? samples : samples.slice(),
      sampleRate
    })
    return false
  }

  /** Hands an active on-device session the renderer's port, so its audio skips this process. */
  attachAudioPort(owner: string, port: MessagePortMain): boolean {
    const session = this.state.sessions.get(owner)
    if (session?.phase !== 'active' || !session.engine) {
      return false
    }
    return session.engine.worker.attachAudioPort(session.streamId, port)
  }

  stopDictation(owner = 'desktop', options: { discard?: boolean } = {}): Promise<void> {
    return stopSttDictation(this.state, owner, options)
  }

  prepareModelForDeletion(modelId: string): Promise<void> {
    return prepareSttModelForDeletion(this.state, modelId)
  }

  /** The one warm-up entry point; an engine that needs a first inference to be fast does it behind this. */
  prewarm(modelId: string, language?: string, retryFailed = false): Promise<void> {
    return prewarmSttModel(this.state, modelId, language, retryFailed).catch((error: unknown) =>
      console.warn('[speech] Model pre-warm failed:', modelId, error)
    )
  }

  setIdleUnloadDelay(ms: number | null): void {
    if (this.state.idleUnloadMs === ms) {
      return
    }
    this.state.idleUnloadMs = ms
    const engine = this.state.engine
    if (engine && sttEngineUsers(this.state, engine).length === 0) {
      scheduleSttIdleTeardown(this.state)
    }
  }

  unloadIdleModel(): Promise<void> {
    // A pre-warm still reading the model state must not load it after this.
    this.state.prewarmGeneration += 1
    return teardownIdleSttEngine(this.state)
  }

  /** Unloads the recognizer now, or when the dictations using it end; resolves once it is gone. */
  unloadModelWhenIdle(): Promise<void> {
    this.state.prewarmGeneration += 1
    const engine = this.state.engine
    if (!engine || sttEngineUsers(this.state, engine).length === 0) {
      return teardownIdleSttEngine(this.state)
    }
    return new Promise((resolve) => engine.onUnloaded.push(resolve))
  }
}
