import { EventEmitter } from 'node:events'
import type { MessagePortMain } from 'electron'
import {
  consumeStreamBacklog,
  replayStreamBacklog,
  startCpuSpanProbe,
  type CpuSpanProbeHandle,
  type Feed,
  type Open,
  type StreamBacklog
} from './stt-cpu-span-probe'
import { OFFLINE_DECODE_CHUNK_SECONDS } from './stt-offline-audio-chunker'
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

/**
 * Runs transcribe-cpp on the GPU and, when the GPU fails to load, errors, stalls or crashes the
 * process, moves every dictation to a CPU-only process and replays the audio not yet decoded.
 * For an empty transcript on VAD-confirmed speech, only that span is checked on CPU; the GPU is
 * replaced and marked failed only if CPU decodes text for that same span.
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
  private probe: CpuSpanProbeHandle | null = null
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
    if (msg.type === 'discard' && this.probe?.streamId === msg.streamId) {
      this.probe.cancel()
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
    this.probe?.cancel()
    return this.child.terminate()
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

  private receive(message: ChildMessage): void {
    if (message.type === 'error' && this.canFallBack()) {
      this.fallBack(!this.ready)
      return
    }
    if (message.type === 'error' && !message.streamId && this.ready) {
      // The CPU replacement could not load: fail every dictation now rather than answer them empty.
      this.detachChild()
      void this.child.terminate().catch(() => undefined)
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
      if (this.probe?.streamId === message.streamId) {
        this.probe.heldStopped = true
        return
      }
      this.streams.delete(message.streamId)
      this.watchForStall(true)
    }
    this.emit('message', message)
  }

  private receiveChunk(message: Extract<ChildMessage, { type: 'chunk' }>): void {
    const { streamId, text, samples, speech } = message
    const stream = this.streams.get(streamId)
    if (
      !text &&
      speech &&
      this.canFallBack() &&
      !this.probe &&
      stream &&
      stream.pending !== 'discard'
    ) {
      const spanFeeds = consumeStreamBacklog(stream, samples, true)
      this.watchForStall(true)
      if (spanFeeds.length > 0) {
        this.launchSpanProbe(streamId, stream.open, spanFeeds)
      }
      return
    }
    // Keep audio after an active probe's span until the probe decides whether to promote CPU.
    if (stream && (text || this.probe?.streamId !== streamId)) {
      consumeStreamBacklog(stream, samples, false)
    }
    this.watchForStall(true)
    if (text) {
      this.emit('message', { type: 'final', streamId, text })
    }
  }

  private launchSpanProbe(streamId: string, open: Open | null, spanFeeds: Feed[]): void {
    this.probe = startCpuSpanProbe({
      spawn: this.spawn,
      init: this.init,
      streamId,
      open,
      spanFeeds,
      timeoutMs: GPU_STALL_TIMEOUT_MS,
      onConfirmedText: (text) => {
        this.gpu.markGpuFailed()
        this.emit('message', { type: 'final', streamId, text })
      },
      onSettled: (settled) => {
        this.probe = null
        if (!settled.canceled && !settled.failed && settled.confirmedText) {
          this.promoteProbeToCpu(settled.child, settled.streamId, settled.heldStopped)
          return
        }
        void settled.child.terminate().catch(() => undefined)
        if (settled.heldStopped) {
          this.finishHeldStop(settled.streamId)
        }
      }
    })
  }

  private promoteProbeToCpu(
    cpuChild: SttWorkerProcess,
    streamId: string,
    heldStopped: boolean
  ): void {
    this.clearStallTimer()
    this.detachChild()
    void this.child.terminate().catch(() => undefined)
    this.markOnCpuReady = false
    this.cpuOnly = true
    this.attach(cpuChild)
    const stream = this.streams.get(streamId)
    const hasRemainder = !!stream && stream.feeds.length > 0 && stream.pending !== 'discard'
    if (heldStopped && !hasRemainder) {
      this.finishHeldStop(streamId)
    }
    for (const [id, pendingStream] of this.streams) {
      if (id === streamId && !hasRemainder) {
        continue
      }
      replayStreamBacklog(
        this.child,
        id,
        id === streamId && heldStopped && !pendingStream.pending
          ? { ...pendingStream, pending: 'stop' }
          : pendingStream
      )
    }
    this.streams.clear()
  }

  private finishHeldStop(streamId: string): void {
    this.streams.delete(streamId)
    this.watchForStall(true)
    this.emit('message', { type: 'stopped', streamId })
  }

  /** `persist`: the GPU itself failed (crash or load error), not just this audio. */
  private fallBack(persist: boolean): void {
    this.clearStallTimer()
    this.probe?.cancel()
    this.detachChild()
    void this.child.terminate().catch(() => undefined)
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
