import { LIVE_SEGMENT_PAUSE_MS } from '#shared/live/live-session-protocol'

const FRAME_MS = 20
// Quiet rooms sit near 0.001 RMS and speech near 0.05; the floor follows the room between them.
const MIN_SPEECH_RMS = 0.006
const SPEECH_OVER_FLOOR = 3
const FLOOR_FOLLOW = 0.05
const SPEECH_START_MS = 60
const MIN_PHRASE_SPEECH_MS = 250
const PREROLL_MS = 400
// Enough of the pause that a soft last syllable isn't cut.
const KEPT_TAIL_MS = 150
const MAX_PHRASE_SECONDS = 30

/**
 * Cuts a microphone signal at pauses by loudness alone, for a cloud model: only stretches with speech
 * are uploaded, and silence never leaves the device. On-device models cut with Silero instead.
 */
export class EnergyPauseSegmenter {
  private readonly frameSamples: number
  private carry: Float32Array = new Float32Array(0)
  private preroll: Float32Array[] = []
  private phrase: Float32Array[] = []
  private floor = MIN_SPEECH_RMS / SPEECH_OVER_FLOOR
  private loudRun = 0
  private speechFrames = 0
  private silentFrames = 0
  private inSpeech = false

  constructor(private readonly sampleRate: number) {
    this.frameSamples = Math.round((sampleRate * FRAME_MS) / 1000)
  }

  /** A phrase is being spoken. */
  get phraseOpen(): boolean {
    return this.inSpeech
  }

  /** Returns the phrases that a pause ended within these samples. */
  push(samples: Float32Array): Float32Array[] {
    const signal = new Float32Array(this.carry.length + samples.length)
    signal.set(this.carry)
    signal.set(samples, this.carry.length)
    const ready: Float32Array[] = []
    let offset = 0
    for (; offset + this.frameSamples <= signal.length; offset += this.frameSamples) {
      const phrase = this.route(signal.slice(offset, offset + this.frameSamples))
      if (phrase) {
        ready.push(phrase)
      }
    }
    this.carry = signal.slice(offset)
    return ready
  }

  /** The open phrase, if it holds speech. */
  flush(): Float32Array | null {
    const phrase = this.inSpeech ? this.close(0) : null
    this.preroll = []
    this.carry = new Float32Array(0)
    return phrase
  }

  private frames(ms: number): number {
    return Math.ceil(ms / FRAME_MS)
  }

  private route(frame: Float32Array): Float32Array | null {
    let energy = 0
    for (const sample of frame) {
      energy += sample * sample
    }
    const rms = Math.sqrt(energy / frame.length)
    const loud = rms >= Math.max(MIN_SPEECH_RMS, this.floor * SPEECH_OVER_FLOOR)
    if (!loud) {
      this.floor += (rms - this.floor) * FLOOR_FOLLOW
    }
    if (!this.inSpeech) {
      this.preroll.push(frame)
      if (this.preroll.length > this.frames(PREROLL_MS)) {
        this.preroll.shift()
      }
      this.loudRun = loud ? this.loudRun + 1 : 0
      if (this.loudRun >= this.frames(SPEECH_START_MS)) {
        this.inSpeech = true
        this.phrase = this.preroll
        this.preroll = []
        this.speechFrames = this.loudRun
        this.silentFrames = 0
        this.loudRun = 0
      }
      return null
    }
    this.phrase.push(frame)
    this.speechFrames += loud ? 1 : 0
    this.silentFrames = loud ? 0 : this.silentFrames + 1
    if (this.silentFrames >= this.frames(LIVE_SEGMENT_PAUSE_MS)) {
      return this.close(this.silentFrames - this.frames(KEPT_TAIL_MS))
    }
    if (this.phrase.length * this.frameSamples >= MAX_PHRASE_SECONDS * this.sampleRate) {
      return this.close(0)
    }
    return null
  }

  /** `dropFrames`: trailing silence left out. A click or cough alone returns nothing. */
  private close(dropFrames: number): Float32Array | null {
    const kept = this.phrase.slice(0, this.phrase.length - Math.max(0, dropFrames))
    const spoke = this.speechFrames >= this.frames(MIN_PHRASE_SPEECH_MS)
    this.inSpeech = false
    this.phrase = []
    this.speechFrames = 0
    this.silentFrames = 0
    if (!spoke) {
      return null
    }
    const joined = new Float32Array(kept.length * this.frameSamples)
    kept.forEach((frame, index) => joined.set(frame, index * this.frameSamples))
    return joined
  }
}
