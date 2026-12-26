import { EventEmitter } from 'node:events'
import type { MessagePortMain } from 'electron'
import { LOCAL_DICTATION_STOP_TIMEOUT_MS } from '../../shared/speech/dictation/dictation-finish-deadlines'
import {
  consumeStreamBacklog,
  CpuSpanChecker,
  isSpanCheckId,
  replayStreamBacklog,
  type SpanCheck,
  type StreamBacklog
} from './stt-cpu-span-probe'
import { OFFLINE_DECODE_CHUNK_SECONDS } from './stt-offline-audio-chunker'
import { SttTranscriptOrder } from './stt-transcript-order'
import type { SttWorkerProcess, SttWorkerRequest } from './stt-worker-process'

export type SpawnSttChild = (options: { cpuOnly: boolean }) => SttWorkerProcess

export type SttGpuPolicy = {
  /** False when the user turned the GPU off or this machine's GPU already failed. */
  allowGpu(): boolean
  markGpuFailed(): void
}

type ChildMessage =
  | { type: 'chunk'; streamId: string; text: string; samples: number; speech?: boolean }
  | { type: 'speech-pending'; streamId: string; pending: boolean }
  | {
      type: 'ready' | 'loading' | 'stopped' | 'discarded' | 'error' | 'partial' | 'final'
      streamId?: string
      text?: string
      error?: string
    }

// Per load step or decode. Well under the session's 60 s start and stop timeouts, so a CPU replay still fits;
// covers first-run shader compiles.
const GPU_STALL_TIMEOUT_MS = 25_000
// CPU check progress doesn't reach the session, so a stop held for one must answer well inside its stop deadline.
const HELD_STOP_CHECK_TIMEOUT_MS = LOCAL_DICTATION_STOP_TIMEOUT_MS / 2

/**
 * Runs transcribe-cpp on the GPU and, when the GPU fails to load, errors, stalls or crashes the
 * process, moves every dictation to a CPU-only process and replays the audio not yet decoded.
 * An empty transcript on VAD-confirmed speech is checked on CPU span by span; the GPU is replaced
 * and marked failed only once CPU cleanly decodes text for one of those spans.
 * Session code sees one worker throughout.
 */
class SttCpuFallbackWorker extends EventEmitter implements SttWorkerProcess {
  private child!: SttWorkerProcess
  private detachChild: () => void = () => undefined
  private cpuOnly: boolean
  private init: Extract<SttWorkerRequest, { type: 'init' }> | null = null
  private ready = false
  private exitRequested = false
  private markOnCpuReady = false
  private readonly streams = new Map<string, StreamBacklog>()
  private readonly order = new SttTranscriptOrder((message) => this.emit('message', message), {
    ms: HELD_STOP_CHECK_TIMEOUT_MS,
    // A CPU too slow to check before the session gives up loses the span, not the dictation.
    onExpired: () => this.checker?.fail()
  })
  private checker: CpuSpanChecker | null = null
  private checkerFailed = false
  private readonly retiring = new Set<Promise<number>>()
  private stallTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly spawn: SpawnSttChild,
    private readonly gpu: SttGpuPolicy
  ) {
    super()
    this.cpuOnly = !gpu.allowGpu()
    this.attach(spawn({ cpuOnly: this.cpuOnly }))
  }

  postMessage(msg: SttWorkerRequest): void {
    if (msg.type === 'init') {
      this.init = msg
    } else if (msg.type === 'open' && this.canFallBack()) {
      this.backlog(msg.streamId).open = msg
    } else if (msg.type === 'feed' && this.canFallBack()) {
      const stream = this.backlog(msg.streamId)
      stream.feeds.push(msg)
      stream.seconds += msg.samples.length / msg.sampleRate
    } else if ((msg.type === 'stop' || msg.type === 'discard') && this.canFallBack()) {
      this.backlog(msg.streamId).pending = msg.type
    }
    if (msg.type === 'discard') {
      this.order.drop(msg.streamId)
      this.checker?.cancel(msg.streamId)
      this.dropIdleChecker()
    }
    this.watchForStall(false)
    this.child.postMessage(msg)
  }

  /** A GPU process keeps audio on IPC, where this wrapper can hold it for a CPU replay. */
  attachAudioPort(streamId: string, port: MessagePortMain): boolean {
    return !this.canFallBack() && this.child.attachAudioPort(streamId, port)
  }

  terminate(): Promise<number> {
    this.exitRequested = true
    this.clearStallTimer()
    this.dropChecker()
    const exited = this.child.terminate()
    // Unloaded means no child this worker started still holds the model files.
    return Promise.all([exited, ...this.retiring]).then(() => exited)
  }

  private canFallBack(): boolean {
    return this.init !== null && !this.cpuOnly && !this.exitRequested
  }

  private backlog(streamId: string): StreamBacklog {
    let stream = this.streams.get(streamId)
    if (!stream) {
      stream = { open: null, feeds: [], start: 0, seconds: 0, pending: null }
      this.streams.set(streamId, stream)
    }
    return stream
  }

  private attach(child: SttWorkerProcess): void {
    const onMessage = (message: ChildMessage): void => this.receive(message)
    const onExit = (code: number): void => {
      // An idle process killed from outside (OOM, Activity Monitor) is not a GPU failure.
      if (this.canFallBack() && (!this.ready || this.streams.size > 0)) {
        this.fallBack(true)
      } else {
        // The GPU already answered what CPU checks still hold: release it before the session hears of the exit.
        this.checker?.fail()
        this.emit('exit', code)
      }
    }
    child.on('message', onMessage)
    child.on('exit', onExit)
    this.child = child
    this.detachChild = () => {
      child.off('message', onMessage)
      child.off('exit', onExit)
    }
  }

  private retire(child: SttWorkerProcess): void {
    const exited = child.terminate().catch(() => 1)
    this.retiring.add(exited)
    void exited.then(() => this.retiring.delete(exited))
  }

  private receive(message: ChildMessage): void {
    // Span checks answer on the CPU child's own listener, also after it takes over.
    if (isSpanCheckId(message.streamId)) {
      return
    }
    if (message.type === 'error' && this.canFallBack()) {
      this.fallBack(!this.ready)
      return
    }
    if (message.type === 'error' && !message.streamId && this.ready) {
      // The CPU replacement could not load: fail every dictation now rather than answer them empty.
      this.detachChild()
      this.retire(this.child)
      this.emit('exit', 1)
      return
    }
    if (message.type === 'loading') {
      this.watchForStall(true)
      return
    }
    if (message.type === 'chunk') {
      this.receiveChunk(message)
      return
    }
    if (message.type === 'ready') {
      if (this.markOnCpuReady) {
        this.markOnCpuReady = false
        this.gpu.markGpuFailed()
      }
      if (this.ready) {
        return
      }
      this.ready = true
      this.watchForStall(true)
    } else if (message.type === 'stopped' && message.streamId) {
      this.streams.delete(message.streamId)
      this.watchForStall(true)
      this.order.stopped(message.streamId)
      return
    }
    this.emit('message', message)
  }

  private receiveChunk(message: Extract<ChildMessage, { type: 'chunk' }>): void {
    const { streamId, text, samples, speech } = message
    const stream = this.streams.get(streamId)
    const check =
      !text &&
      speech === true &&
      stream?.pending !== 'discard' &&
      this.canFallBack() &&
      !this.checkerFailed
    const span = stream ? consumeStreamBacklog(stream, samples, check) : []
    this.watchForStall(true)
    if (check && stream && span.length > 0) {
      this.order.awaitCheck(streamId, this.spanChecker().check(streamId, stream.open, span))
    } else if (text) {
      this.order.text(streamId, text)
    }
  }

  private spanChecker(): CpuSpanChecker {
    if (!this.checker) {
      const checker = new CpuSpanChecker({
        spawn: this.spawn,
        init: this.init,
        timeoutMs: GPU_STALL_TIMEOUT_MS,
        onSettled: (check) => this.settleCheck(check),
        onFailed: () => {
          this.checkerFailed = true
          if (this.checker === checker) {
            this.dropChecker()
          }
        }
      })
      this.checker = checker
    }
    return this.checker
  }

  private settleCheck(check: SpanCheck): void {
    if (check.ok && check.texts.length > 0 && this.canFallBack()) {
      this.promoteChecker()
    }
    this.order.release(check.streamId)
    this.dropIdleChecker()
  }

  /** CPU decoded words the GPU returned empty: that CPU child takes over every dictation. */
  private promoteChecker(): void {
    if (!this.checker) {
      return
    }
    this.clearStallTimer()
    this.detachChild()
    this.retire(this.child)
    this.markOnCpuReady = false
    this.cpuOnly = true
    this.gpu.markGpuFailed()
    this.attach(this.checker.adopt())
    // Every stream reopens, so one whose audio is all decoded still gets its vocabulary and its stop.
    for (const [streamId, stream] of this.streams) {
      replayStreamBacklog(this.child, streamId, stream)
    }
    this.streams.clear()
  }

  /** A checker is a second loaded model, so it lives only while it has spans to check. */
  private dropIdleChecker(): void {
    if (this.checker?.idle && this.checker.child !== this.child) {
      this.dropChecker()
    }
  }

  private dropChecker(): void {
    const checker = this.checker
    this.checker = null
    checker?.close()
    if (checker && checker.child !== this.child) {
      this.retire(checker.child)
    }
  }

  /** `persist`: the GPU itself failed (crash or load error), not just this audio. */
  private fallBack(persist: boolean): void {
    this.clearStallTimer()
    // Spans still on CPU release without text; the replay covers only audio the GPU never answered.
    this.checker?.fail()
    this.detachChild()
    this.retire(this.child)
    // Persist only once CPU loads the model: a broken model must not turn the GPU off.
    this.markOnCpuReady = persist
    this.cpuOnly = true
    this.attach(this.spawn({ cpuOnly: true }))
    if (this.init) {
      this.child.postMessage(this.init)
    }
    for (const [streamId, stream] of this.streams) {
      replayStreamBacklog(this.child, streamId, stream)
    }
    this.streams.clear()
  }

  /** The GPU owes progress while loading, finishing a stop, or once a full chunk waits undecoded. */
  private owesProgress(): boolean {
    if (!this.ready) {
      return this.init !== null
    }
    for (const stream of this.streams.values()) {
      if (stream.pending === 'stop' || stream.seconds > OFFLINE_DECODE_CHUNK_SECONDS) {
        return true
      }
    }
    return false
  }

  /** `progressed`: the GPU just answered, so a running timer restarts. */
  private watchForStall(progressed: boolean): void {
    if (progressed || !this.canFallBack() || !this.owesProgress()) {
      this.clearStallTimer()
    }
    if (this.stallTimer || !this.canFallBack() || !this.owesProgress()) {
      return
    }
    // Not persisted: a first-run shader compile or cold model read can be slow once and fine after.
    this.stallTimer = setTimeout(() => this.fallBack(false), GPU_STALL_TIMEOUT_MS)
    this.stallTimer.unref?.()
  }

  private clearStallTimer(): void {
    if (this.stallTimer) {
      clearTimeout(this.stallTimer)
      this.stallTimer = null
    }
  }
}

export function spawnSttWorkerWithCpuFallback(
  spawn: SpawnSttChild,
  gpu: SttGpuPolicy
): SttWorkerProcess {
  return new SttCpuFallbackWorker(spawn, gpu)
}
