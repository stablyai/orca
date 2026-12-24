import { errorMessage } from '#shared/errors/error-message'
import { CLOUD_TRANSCRIPTION_SAMPLE_RATE } from '#shared/speech/dictation/dictation-finish-deadlines'
import type { CloudTranscriptionTarget } from './cloud-transcription-target'
import { OpenAiTranscriptionSession } from './openai-transcription-client'
import { resampleToRate } from './stt-audio-resample'
import { EnergyPauseSegmenter } from './stt-energy-pause-segmenter'
import type { SttEventSink } from './stt-service'

/**
 * An open mic on a cloud model: each phrase is uploaded as its pause ends it, so text arrives per phrase
 * and never while it is spoken. A provider's realtime transcription connection would be needed for that.
 */
export const OPEN_MIC_PROVIDER_CHANGED_ERROR =
  'The speech provider changed during the call. Start the call again to use the new one.'

export type OpenMicRecipient = Pick<CloudTranscriptionTarget, 'url' | 'model'>

const KEPT_CALLS = 16

/** The server and model a call's first session was started toward; a later session of that call gets no other. */
export function recipientForCall(
  kept: Map<string, OpenMicRecipient>,
  call: string | undefined,
  now: OpenMicRecipient
): OpenMicRecipient {
  if (!call) {
    return now
  }
  const first = kept.get(call)
  if (!first) {
    kept.set(call, { url: now.url, model: now.model })
    const oldest = kept.keys().next()
    if (kept.size > KEPT_CALLS && !oldest.done) {
      kept.delete(oldest.value)
    }
    return now
  }
  if (first.url !== now.url || first.model !== now.model) {
    throw new Error(OPEN_MIC_PROVIDER_CHANGED_ERROR)
  }
  return first
}

export class OpenMicCloudSession {
  private readonly segmenter = new EnergyPauseSegmenter(CLOUD_TRANSCRIPTION_SAMPLE_RATE)
  private readonly uploading = new Set<OpenAiTranscriptionSession>()
  private uploads: Promise<void> = Promise.resolve()
  private pending = false
  private failed = false
  private canceled = false

  /**
   * `recipient` is the server and model the call was started toward. The key is still read per phrase,
   * but a phrase whose target is another server or model is not uploaded: speech must not move to a
   * recipient the user did not start this call with.
   */
  constructor(
    private readonly readTarget: () => CloudTranscriptionTarget | Promise<CloudTranscriptionTarget>,
    private readonly recipient: OpenMicRecipient,
    private readonly language: string | undefined,
    private readonly vocabulary: readonly string[],
    private readonly sink: () => SttEventSink
  ) {}

  private readonly boundTarget = async (): Promise<CloudTranscriptionTarget> => {
    const target = await this.readTarget()
    if (target.url !== this.recipient.url || target.model !== this.recipient.model) {
      throw new Error(OPEN_MIC_PROVIDER_CHANGED_ERROR)
    }
    return target
  }

  /** Never reaches an upload cap: each phrase is its own request. */
  feedAudio(samples: Float32Array, sampleRate: number): boolean {
    if (this.canceled || this.failed) {
      return false
    }
    const normalized = resampleToRate(samples, sampleRate, CLOUD_TRANSCRIPTION_SAMPLE_RATE)
    for (const phrase of this.segmenter.push(normalized)) {
      this.upload(phrase)
    }
    this.notePending()
    return false
  }

  /** Uploads the phrase being spoken and waits for every answer; the text has already gone to the sink. */
  async finish(): Promise<string> {
    const rest = this.segmenter.flush()
    if (rest && !this.canceled && !this.failed) {
      this.upload(rest)
    }
    await this.uploads
    this.notePending()
    return ''
  }

  cancel(): void {
    this.canceled = true
    for (const session of this.uploading) {
      session.cancel()
    }
    this.uploading.clear()
  }

  // Speech counts as pending until its text is posted, as for an on-device stream.
  private notePending(): void {
    const pending = this.segmenter.phraseOpen || this.uploading.size > 0
    if (pending !== this.pending && !this.canceled) {
      this.pending = pending
      this.sink()({ type: 'speech-pending', pending })
    }
  }

  private upload(phrase: Float32Array): void {
    const session = new OpenAiTranscriptionSession(this.boundTarget, this.language, this.vocabulary)
    session.feedAudio(phrase, CLOUD_TRANSCRIPTION_SAMPLE_RATE)
    this.uploading.add(session)
    const answer = session.finish()
    // Why: a later phrase can fail while an earlier one is still awaited; the chain below reports it in order.
    answer.catch(() => undefined)
    // In spoken order, whichever answers first.
    this.uploads = this.uploads.then(async () => {
      try {
        const text = await answer
        if (text && !this.canceled && !this.failed) {
          this.sink()({ type: 'final', text })
        }
      } catch (error) {
        if (!this.canceled && !this.failed) {
          this.failed = true
          this.sink()({ type: 'error', error: errorMessage(error) })
        }
      } finally {
        this.uploading.delete(session)
        this.notePending()
      }
    })
  }
}
