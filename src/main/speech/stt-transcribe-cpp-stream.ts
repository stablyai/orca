import { availableParallelism } from 'node:os'
import type * as TranscribeCpp from 'transcribe-cpp'
import { boundedChunks, type AudioSegmenter } from './stt-offline-audio-chunker'
import { LiveDecode } from './stt-live-decode'
import { VadPauseSegmenter } from './stt-vad-pause-segmenter'

// Whisper pads every decode to a 30 s window, so each phrase costs a full decode. Where that takes longer than the
// speech (and silence) it covers, per-pause decodes queue up behind the speaker, so that dictation stops cutting.
// Two in a row, so one slow first run or load spike doesn't.
export const SLOW_PHRASE_DECODES_BEFORE_NO_CUTS = 2
// Dropped silence still counts as covered; report it so the host's replay buffer and stall watch don't grow through long pauses.
export const SILENCE_COVERAGE_REPORT_SECONDS = 5
// The CPU fallback keeps uncommitted audio for a replay and takes over 30 s of it for a stalled GPU.
export const COMMIT_AFTER_SECONDS = 20
// A live dictation with no quiet to commit at restarts its stream by then, at a pause if it can.
export const LIVE_COMMIT_BY_SECONDS = 25

// Past ~8 threads decode slowed 2-4x under load in the 2026-11 benchmark; E-cores and SMT siblings
// don't help. Half the logical CPUs is close to the performance cores on Apple silicon and SMT x86.
export function performanceCoreThreads(): number {
  const logical = availableParallelism()
  return Math.min(logical, 8, Math.max(4, Math.floor(logical / 2)))
}

// Totals, not the nominal rate ratio: per-feed resampling rounds, and the drift would replay decoded audio.
export type StreamCoverage = {
  options: TranscribeCpp.TranscribeOptions
  /** Streaming models only, unless another dictation already streams. */
  live: LiveDecode | null
  segmenter: AudioSegmenter
  vad: TranscribeCpp.VadSession | null
  inputSamples: number
  resampledSamples: number
  reportedSamples: number
  /** Stream position the last phrase decode reached, for its speed check. */
  decodedSamples: number
  slowPhraseDecodes: number
  speechPending: boolean
  /** Phrases since the last commit and their live text. */
  span: { audio: Float32Array[]; samples: number; texts: string[]; speech: boolean }
}

export function createStreamCoverage(params: {
  session: TranscribeCpp.Session
  options: TranscribeCpp.TranscribeOptions
  modelRate: number
  live: boolean
  vad: TranscribeCpp.VadSession | null
  vadFrameSamples?: number
}): StreamCoverage {
  const { session, options, modelRate, live, vad, vadFrameSamples } = params
  const vadConfig =
    vad && vadFrameSamples !== undefined ? { vad, frameSamples: vadFrameSamples } : null
  const stream: StreamCoverage = {
    options,
    live: live ? new LiveDecode(session, options, modelRate, vadConfig) : null,
    segmenter: boundedChunks(modelRate),
    vad,
    inputSamples: 0,
    resampledSamples: 0,
    reportedSamples: 0,
    decodedSamples: 0,
    slowPhraseDecodes: 0,
    speechPending: false,
    span: { audio: [], samples: 0, texts: [], speech: false }
  }
  if (vadConfig && !live) {
    stream.segmenter = new VadPauseSegmenter(
      vadConfig.vad,
      modelRate,
      vadConfig.frameSamples,
      () => stream.slowPhraseDecodes < SLOW_PHRASE_DECODES_BEFORE_NO_CUTS
    )
  }
  return stream
}

export function dropStreamCoverage(stream: StreamCoverage): void {
  stream.vad?.dispose()
  stream.live?.reset()
}

export function notePhraseDecodeSpeed(
  stream: StreamCoverage,
  decodeMs: number,
  spokenMs: number
): void {
  if (stream.slowPhraseDecodes >= SLOW_PHRASE_DECODES_BEFORE_NO_CUTS) {
    return
  }
  stream.slowPhraseDecodes = decodeMs > spokenMs ? stream.slowPhraseDecodes + 1 : 0
  if (stream.slowPhraseDecodes === SLOW_PHRASE_DECODES_BEFORE_NO_CUTS) {
    console.warn(
      '[speech] Phrases decode slower than they are spoken; this dictation cuts only at 30 s'
    )
  }
}
