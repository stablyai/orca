import type * as TranscribeCpp from 'transcribe-cpp'
import { OfflineAudioChunker } from './stt-offline-audio-chunker'

// Silero's own defaults: a frame at or above this is speech; inside speech, one below the second is silence.
const SPEECH_PROBABILITY = 0.5
export const SILENCE_PROBABILITY = 0.35
// A pause this long ends the phrase before it, which then decodes for live text; every cut costs a decode.
export const VAD_PAUSE_SECONDS = 0.6
// Silence kept ahead of detected speech so a soft first syllable isn't clipped.
const SPEECH_PREROLL_SECONDS = 0.4
// Silero's minimum speech: a click or cough alone doesn't end a phrase; it waits for the speech after it, as without a detector.
const MIN_PHRASE_SPEECH_SECONDS = 0.25

export type VadStream = Pick<TranscribeCpp.VadSession, 'streamFeed' | 'streamFlush'>

/**
 * Cuts one dictation's audio at pauses so an offline model can decode each phrase as it ends, and drops the
 * silence between phrases. Phrases longer than the decode bound still split at their quietest point.
 */
export class VadPauseSegmenter {
  private readonly phrase: OfflineAudioChunker
  private readonly pauseFrames: number
  private readonly minSpeechFrames: number
  private readonly prerollSamples: number
  private unscored: Float32Array = new Float32Array(0)
  private preroll: Float32Array[] = []
  private prerollLength = 0
  private inSpeech = false
  private speechFrames = 0
  private silentFrames = 0
  private vadFailed = false
  private readonly speechPhrases = new WeakSet<Float32Array>()

  /** `cutsAtPauses` false: phrases end only at the decode bound and at stop, as without a detector. */
  constructor(
    private readonly vad: VadStream,
    sampleRate: number,
    private readonly frameSamples: number,
    private readonly cutsAtPauses: () => boolean = () => true
  ) {
    this.phrase = new OfflineAudioChunker(sampleRate)
    this.pauseFrames = Math.ceil((VAD_PAUSE_SECONDS * sampleRate) / frameSamples)
    this.minSpeechFrames = Math.ceil((MIN_PHRASE_SPEECH_SECONDS * sampleRate) / frameSamples)
    this.prerollSamples = Math.round(SPEECH_PREROLL_SECONDS * sampleRate)
  }

  /** Samples pushed but neither returned nor dropped as silence. */
  get heldSamples(): number {
    return this.unscored.length + this.prerollLength + this.phrase.heldSamples
  }

  /** At least a phrase's worth of speech not cut yet (a lone click isn't); after a detector error, until stop. */
  get phraseOpen(): boolean {
    return this.inSpeech && (this.vadFailed || this.speechFrames >= this.minSpeechFrames)
  }

  /** A returned phrase that held at least the minimum speech, so an empty decode of it is suspect. */
  isSpeech(phrase: Float32Array): boolean {
    return this.speechPhrases.has(phrase)
  }

  /** Return the phrases that ended (or reached the decode bound) within these samples. */
  async push(samples: Float32Array, signal?: AbortSignal): Promise<Float32Array[]> {
    if (this.vadFailed) {
      return this.phrase.push(samples)
    }
    this.unscored = concat(this.unscored, samples)
    try {
      return this.route((await this.vad.streamFeed(samples, signal ? { signal } : undefined)).probs)
    } catch (error) {
      if (signal?.aborted) {
        return []
      }
      return this.stopSegmenting(error)
    }
  }

  /** Return the rest of an open phrase; trailing silence is dropped. */
  async flush(): Promise<Float32Array[]> {
    let ready: Float32Array[] = []
    if (!this.vadFailed) {
      try {
        ready = this.route((await this.vad.streamFlush()).probs, true)
      } catch (error) {
        ready = this.stopSegmenting(error)
      }
    }
    const rest = this.inSpeech ? this.phrase.flush() : null
    if (rest && !this.vadFailed && this.speechFrames >= this.minSpeechFrames) {
      this.speechPhrases.add(rest)
    }
    this.inSpeech = false
    this.preroll = []
    this.prerollLength = 0
    return rest ? [...ready, rest] : ready
  }

  // A detector error must not cost the dictation: keep every held sample and finish as bounded chunks.
  private stopSegmenting(error: unknown): Float32Array[] {
    console.warn('[speech] Silero VAD failed mid-dictation; text arrives at stop:', error)
    this.vadFailed = true
    this.inSpeech = true
    const ready: Float32Array[] = []
    for (const held of [...this.preroll, this.unscored]) {
      ready.push(...this.phrase.push(held))
    }
    this.preroll = []
    this.prerollLength = 0
    this.unscored = new Float32Array(0)
    return ready
  }

  private route(probs: readonly number[], last = false): Float32Array[] {
    const ready: Float32Array[] = []
    let offset = 0
    for (const probability of probs) {
      // The flushed last frame is zero padded past the real audio.
      const end = Math.min(this.unscored.length, offset + this.frameSamples)
      const frame = this.unscored.subarray(offset, end)
      offset = end
      if (!this.inSpeech && probability >= SPEECH_PROBABILITY) {
        this.inSpeech = true
        this.speechFrames = 0
        this.silentFrames = 0
        for (const held of this.preroll) {
          ready.push(...this.phrase.push(held))
        }
        this.preroll = []
        this.prerollLength = 0
      }
      if (!this.inSpeech) {
        this.holdPreroll(frame)
        continue
      }
      const emitted = this.phrase.push(frame)
      ready.push(...emitted)
      this.speechFrames += probability >= SPEECH_PROBABILITY ? 1 : 0
      this.silentFrames = probability < SILENCE_PROBABILITY ? this.silentFrames + 1 : 0
      if (this.speechFrames >= this.minSpeechFrames) {
        for (const chunk of emitted) {
          this.speechPhrases.add(chunk)
        }
      }
      if (
        this.silentFrames >= this.pauseFrames &&
        this.speechFrames >= this.minSpeechFrames &&
        this.cutsAtPauses()
      ) {
        this.inSpeech = false
        const rest = this.phrase.flush()
        if (rest) {
          ready.push(rest)
          this.speechPhrases.add(rest)
        }
      }
    }
    this.unscored = last ? new Float32Array(0) : this.unscored.slice(offset)
    return ready
  }

  private holdPreroll(frame: Float32Array): void {
    this.preroll.push(frame.slice())
    this.prerollLength += frame.length
    while (
      this.preroll.length > 1 &&
      this.prerollLength - this.preroll[0].length >= this.prerollSamples
    ) {
      this.prerollLength -= this.preroll[0].length
      this.preroll.shift()
    }
  }
}

function concat(a: Float32Array, b: Float32Array): Float32Array {
  if (a.length === 0) {
    return b.slice()
  }
  const out = new Float32Array(a.length + b.length)
  out.set(a)
  out.set(b, a.length)
  return out
}

// Optional: without it dictation still works, with text only at the decode bound and at stop.
export async function loadSileroVad(
  transcribe: typeof TranscribeCpp,
  path: string | undefined,
  sampleRate: number
): Promise<TranscribeCpp.TranscribeModel | null> {
  if (!path) {
    return null
  }
  try {
    // Tiny and per-frame; the CPU keeps it off a GPU that may fail over.
    const model = await transcribe.TranscribeModel.load(path, { backend: 'cpu' })
    if (model.vadInfo.sampleRate === sampleRate) {
      return model
    }
    console.warn(
      `[speech] Silero VAD needs ${model.vadInfo.sampleRate} Hz; this model takes ${sampleRate} Hz`
    )
    model.dispose()
  } catch (error) {
    console.warn('[speech] Silero VAD unavailable; text arrives at stop:', error)
  }
  return null
}
