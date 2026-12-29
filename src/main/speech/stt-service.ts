import { speechGpuProbeAllowed } from './stt-gpu-failure-marker'
import type { MessagePortMain } from 'electron'
import {
  dictationVocabulary,
  type DictationTerm
} from '../../shared/speech/dictation/dictation-dictionary'
import {
  createDictationTextPipeline,
  type DictationTextSettings
} from '../../shared/speech/dictation/dictation-text-pipeline'
import { dictationConverterFor } from './dictation-traditional-chinese'
import { getCatalogModel } from './model-catalog'
import type { ModelManager } from './model-manager'
import { sileroVadLanded } from './speech-vad-model'
import type { SpawnSttWorkerProcess, SttWorkerRequest } from './stt-worker-process'
import { prewarmSttModel } from './stt-session-prewarm'
import { findSpeechEngineModulesDir, LOCAL_SPEECH_UNAVAILABLE_ERROR } from './stt-worker-paths'
import { probeWhisperModelFile } from './whisper-model-file-probe'
import type { WhisperModelFileProbe } from '../../shared/speech/models/whisper-model-file'
import { startSttDictation } from './stt-session-start'
import { createSttSessionState, sttEngineUsers, type SttSessionState } from './stt-session-state'
import {
  prepareSttModelForDeletion,
  scheduleSttIdleTeardown,
  shutDownSttEngine,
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

type SpeechDevice = { deviceType: string; name: string; description: string }

export function hasHardwareGpu(devices: readonly SpeechDevice[]): boolean {
  return devices.some(
    ({ deviceType, name, description }) =>
      (deviceType === 'gpu' || deviceType === 'igpu') &&
      !/llvmpipe|lavapipe|swiftshader|microsoft basic render driver/i.test(`${name} ${description}`)
  )
}

export function probeSpeechGpu(
  spawn: SpawnSttWorkerProcess,
  speechModulesDir: string,
  signal?: AbortSignal
): { result: Promise<boolean>; exit: Promise<number> } {
  const worker = spawn()
  const { promise: result, resolve } = Promise.withResolvers<boolean>()
  const stop = (): void => resolve(false)
  const timeout = setTimeout(stop, 10_000)
  signal?.addEventListener('abort', stop)
  // Bound the recommendation wait even if the driver is slow to exit.
  const exit = result.then(() => {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', stop)
    worker.removeAllListeners()
    return worker.terminate()
  })
  worker.on('exit', stop)
  worker.on('error', stop)
  worker.on('message', (reply: { devices?: SpeechDevice[] }) =>
    resolve(hasHardwareGpu(reply.devices ?? []))
  )
  try {
    worker.postMessage({ type: 'probe-backends', speechModulesDir } satisfies SttWorkerRequest)
  } catch {
    stop()
  }
  return { result, exit }
}

export function createSpeechGpuDetector(
  probe: () => Promise<boolean>,
  { platform, arch }: { platform: string; arch: string } = process
): (allowed: boolean) => Promise<boolean> {
  let cached: Promise<boolean> | undefined
  return (allowed) => {
    if (!allowed) {
      return Promise.resolve(false)
    }
    if (platform === 'darwin') {
      return Promise.resolve(arch === 'arm64')
    }
    if (platform !== 'linux' && platform !== 'win32') {
      return Promise.resolve(false)
    }
    cached ??= probe().catch(() => false)
    return cached
  }
}

export class SttService {
  private readonly state: SttSessionState

  constructor(
    modelManager: ModelManager,
    spawnWorker: SpawnSttWorkerProcess,
    private readonly spawnProbe?: SpawnSttWorkerProcess
  ) {
    this.state = createSttSessionState(modelManager, spawnWorker)
    modelManager.setProgressCallback((modelId) => {
      if (sileroVadLanded(modelManager, modelId)) {
        void this.reloadForVad()
      }
    })
  }

  private readonly probeShutdown = new AbortController()
  private probeExit?: Promise<number>
  private detectGpu?: ReturnType<typeof createSpeechGpuDetector>

  async hasSpeechGpu(modulesDir: string | null): Promise<boolean> {
    if (!modulesDir || this.state.shutDown) {
      return false
    }
    const allowed = await speechGpuProbeAllowed(this.state.modelManager.getModelsDir(), modulesDir)
    this.detectGpu ??= createSpeechGpuDetector(async () => {
      if (!this.spawnProbe || this.probeShutdown.signal.aborted) {
        return false
      }
      const probe = probeSpeechGpu(this.spawnProbe, modulesDir, this.probeShutdown.signal)
      this.probeExit = probe.exit
      return probe.result
    })
    return this.detectGpu(allowed)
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
    const converter = dictationConverterFor(model, voice)
    const withPipeline = (convert?: (text: string) => string): SttEventSink => {
      const clean = createDictationTextPipeline(model, voice, terms, convert)
      return clean ? cleanTranscriptEvents(sink, clean) : sink
    }
    return startSttDictation(
      this.state,
      modelId,
      converter instanceof Promise ? sink : withPipeline(converter),
      dictationVocabulary(terms),
      owner,
      voice?.dictationLanguage,
      converter instanceof Promise ? () => converter.then(withPipeline) : undefined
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

  /** Loads a Whisper file in a throwaway speech process; its languages when dictation could use it. */
  async probeWhisperModelFile(path: string): Promise<WhisperModelFileProbe> {
    const speechModulesDir = await findSpeechEngineModulesDir()
    if (!speechModulesDir) {
      return { reason: 'load-failed', error: LOCAL_SPEECH_UNAVAILABLE_ERROR }
    }
    return probeWhisperModelFile({
      spawnWorker: this.state.spawnWorker,
      speechModulesDir,
      path
    })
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

  /** For app exit: resolves once the speech process is gone; none starts after it. */
  async shutDown(): Promise<void> {
    this.probeShutdown.abort()
    await Promise.all([shutDownSttEngine(this.state), this.probeExit])
  }
}
