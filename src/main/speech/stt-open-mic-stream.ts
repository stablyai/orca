import { LIVE_SEGMENT_PAUSE_MS } from '#shared/live/live-session-protocol'
import type { AudioSegmenter } from './stt-offline-audio-chunker'

/** An on-device open mic cuts at pauses the voice-activity model finds. */
export const OPEN_MIC_NEEDS_VAD_ERROR = 'open_mic_vad_not_ready'

// The turn's end is decided past this pause, by the session that listens.
export const OPEN_MIC_PAUSE_SECONDS = LIVE_SEGMENT_PAUSE_MS / 1000
// New speech worth another look at the phrase being spoken.
const INTERIM_MIN_SECONDS = 0.3
// Partials may take this share of the speaker's time, so they never queue up behind the pause that ends the phrase.
const INTERIM_DECODE_SHARE = 0.5

/** Where the partials of one open-mic stream's current phrase stand. */
const QUIET_REPORT_SECONDS = 5

export type OpenMicProgress = {
  /** Samples of the open phrase the last partial covered. */
  interimSamples: number
  interimDecodeMs: number
  interimText: string
  /** Samples fed since the last report while nobody spoke. */
  quietSamples: number
}

export function createOpenMicProgress(): OpenMicProgress {
  return { interimSamples: 0, interimDecodeMs: 0, interimText: '', quietSamples: 0 }
}

// Whether the phrase being spoken has grown enough to decode again for a partial.
function interimDue(progress: OpenMicProgress, phraseSamples: number, sampleRate: number): boolean {
  const grownMs = ((phraseSamples - progress.interimSamples) / sampleRate) * 1000
  return (
    grownMs >= Math.max(INTERIM_MIN_SECONDS * 1000, progress.interimDecodeMs / INTERIM_DECODE_SHARE)
  )
}

export type OpenMicFeed = {
  signal: AbortSignal | undefined
  canceled(): boolean
  transcribe(audio: Float32Array, signal: AbortSignal | undefined): Promise<string>
  /** `undecoded`: samples of later phrases cut in the same feed and still waiting. */
  reportPhrase(text: string, undecoded: number): void
  notePending(pending: boolean): void
  postPartial(text: string): void
}

/** Each phrase is final as its pause ends it; until then the phrase so far decodes again for a partial. */
export async function feedOpenMicStream(
  stream: { openMic: OpenMicProgress | null; segmenter: AudioSegmenter },
  samples: Float32Array,
  sampleRate: number,
  feed: OpenMicFeed
): Promise<void> {
  const progress = stream.openMic
  if (!progress) {
    return
  }
  const phrases = await stream.segmenter.push(samples, feed.signal)
  let undecoded = phrases.reduce((total, phrase) => total + phrase.length, 0)
  for (const phrase of phrases) {
    const text = (await feed.transcribe(phrase, feed.signal)).trim()
    if (feed.canceled()) {
      return
    }
    undecoded -= phrase.length
    progress.interimSamples = 0
    progress.interimText = ''
    feed.reportPhrase(text, undecoded)
  }
  // Why: without its detector no pause ends a phrase, so the call would hold every turn open.
  if (stream.segmenter.failed) {
    feed.notePending(false)
    throw new Error(OPEN_MIC_NEEDS_VAD_ERROR)
  }
  feed.notePending(!!stream.segmenter.phraseOpen)
  // Why: a quiet call posts no phrase, and the host would hold its silence for a replay and take the worker for stalled.
  progress.quietSamples =
    phrases.length > 0 || stream.segmenter.phraseOpen ? 0 : progress.quietSamples + samples.length
  if (progress.quietSamples >= QUIET_REPORT_SECONDS * sampleRate && !feed.canceled()) {
    progress.quietSamples = 0
    feed.reportPhrase('', 0)
  }
  const open = stream.segmenter.openPhrase?.()
  if (!open || feed.canceled() || !interimDue(progress, open.length, sampleRate)) {
    return
  }
  const startedAt = performance.now()
  const text = (await feed.transcribe(open, feed.signal)).trim()
  progress.interimDecodeMs = performance.now() - startedAt
  progress.interimSamples = open.length
  if (text !== progress.interimText && !feed.canceled()) {
    progress.interimText = text
    feed.postPartial(text)
  }
}
