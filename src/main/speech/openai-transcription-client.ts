import { resampleToRate } from './stt-audio-resample'
import type { CloudTranscriptionTarget } from './cloud-transcription-target'
import {
  CLOUD_TRANSCRIPTION_SAMPLE_RATE,
  MAX_CLOUD_TRANSCRIPTION_SECONDS,
  cloudTranscriptionTimeoutMs
} from '../../shared/speech/dictation/dictation-finish-deadlines'
import {
  buildOpenAiTranscriptionForm,
  uploadOpenAiTranscription
} from './openai-transcription-upload'

export {
  postOpenAiTranscription,
  readOpenAiErrorMessage,
  sanitizeOpenAiTranscriptionErrorMessage,
  type OpenAiTranscriptionResponse
} from './openai-transcription-upload'

const MAX_CLOUD_AUDIO_SAMPLES = MAX_CLOUD_TRANSCRIPTION_SECONDS * CLOUD_TRANSCRIPTION_SAMPLE_RATE
const DEFAULT_LIVE_PREVIEW_INTERVAL_MS = 1_500
const DEFAULT_MIN_LIVE_PREVIEW_SAMPLES = CLOUD_TRANSCRIPTION_SAMPLE_RATE / 2
const LIVE_PREVIEW_TIMEOUT_MS = 10_000

/** Lets a compatible server answer partial snapshots cheaply and keep heavier cleanup for the final pass. */
export const TRANSCRIPTION_PHASE_HEADER = 'X-Orca-Transcription-Phase'

export type OpenAiTranscriptionSessionOptions = {
  onPartial?: (text: string) => void
  previewIntervalMs?: number
  minPreviewSamples?: number
}

export class OpenAiTranscriptionSession {
  private chunks: Float32Array[] = []
  private audioSamples = 0
  private readonly abortController = new AbortController()
  private previewTimer: ReturnType<typeof setTimeout> | null = null
  private previewAbortController: AbortController | null = null
  private previewInFlight = false
  private lastPreviewedSamples = 0
  private lastPartialText = ''
  private emittedPartial = false
  private cachedTarget: Promise<CloudTranscriptionTarget> | null = null
  private livePreviewDisabled = false
  private finishing = false
  private readonly onPartial?: (text: string) => void
  private readonly previewIntervalMs: number
  private readonly minPreviewSamples: number

  constructor(
    private readonly readTarget: () => CloudTranscriptionTarget | Promise<CloudTranscriptionTarget>,
    private readonly language?: string,
    private readonly vocabulary: readonly string[] = [],
    options?: OpenAiTranscriptionSessionOptions
  ) {
    this.onPartial = options?.onPartial
    this.previewIntervalMs = options?.previewIntervalMs ?? DEFAULT_LIVE_PREVIEW_INTERVAL_MS
    this.minPreviewSamples = options?.minPreviewSamples ?? DEFAULT_MIN_LIVE_PREVIEW_SAMPLES
  }

  hasEmittedPartial(): boolean {
    return this.emittedPartial
  }

  cancel(): void {
    this.finishing = true
    this.stopPreview()
    this.chunks = []
    this.audioSamples = 0
    this.abortController.abort()
  }

  /** Keeps audio up to the 10-minute upload cap; returns true on the chunk that reaches it. */
  feedAudio(samples: Float32Array, sampleRate: number): boolean {
    const room = MAX_CLOUD_AUDIO_SAMPLES - this.audioSamples
    if (this.abortController.signal.aborted || this.finishing || room <= 0) {
      return false
    }
    const normalized = resampleToRate(samples, sampleRate, CLOUD_TRANSCRIPTION_SAMPLE_RATE)
    const kept = normalized.slice(0, room)
    this.audioSamples += kept.length
    this.chunks.push(kept)
    this.schedulePreviewIfNeeded()
    return this.audioSamples === MAX_CLOUD_AUDIO_SAMPLES
  }

  async finish(): Promise<string> {
    this.finishing = true
    this.stopPreview()
    if (this.chunks.length === 0) {
      return ''
    }

    const target = await this.resolveTarget()
    const chunks = this.chunks
    const totalSamples = this.audioSamples
    this.chunks = []
    const initial = buildOpenAiTranscriptionForm(
      target,
      this.language,
      this.vocabulary,
      chunks,
      true
    )
    const extraHeaders = target.livePreview ? { [TRANSCRIPTION_PHASE_HEADER]: 'final' } : undefined
    const timeout = AbortSignal.timeout(cloudTranscriptionTimeoutMs(totalSamples))
    try {
      return await uploadOpenAiTranscription(
        target,
        initial.form,
        AbortSignal.any([this.abortController.signal, timeout]),
        extraHeaders,
        initial.hasKeywords
          ? () =>
              buildOpenAiTranscriptionForm(target, this.language, this.vocabulary, chunks, false)
                .form
          : undefined
      )
    } catch (error) {
      if (timeout.aborted && !this.abortController.signal.aborted) {
        throw new Error(
          `${target.label} transcription timed out. Check your connection and try again.`
        )
      }
      throw error
    }
  }

  private resolveTarget(): Promise<CloudTranscriptionTarget> {
    if (!this.cachedTarget) {
      this.cachedTarget = Promise.resolve()
        .then(() => this.readTarget())
        .catch((error) => {
          this.cachedTarget = null
          throw error
        })
    }
    return this.cachedTarget
  }

  private stopPreview(): void {
    if (this.previewTimer !== null) {
      clearTimeout(this.previewTimer)
      this.previewTimer = null
    }
    this.previewAbortController?.abort()
    this.previewAbortController = null
  }

  private schedulePreviewIfNeeded(): void {
    if (
      !this.onPartial ||
      this.livePreviewDisabled ||
      this.finishing ||
      this.abortController.signal.aborted ||
      this.previewInFlight ||
      this.previewTimer !== null ||
      this.audioSamples < this.minPreviewSamples ||
      this.audioSamples <= this.lastPreviewedSamples
    ) {
      return
    }
    this.previewTimer = setTimeout(() => {
      this.previewTimer = null
      void this.runPreview()
    }, this.previewIntervalMs)
    this.previewTimer.unref?.()
  }

  private async runPreview(): Promise<void> {
    if (
      !this.onPartial ||
      this.livePreviewDisabled ||
      this.finishing ||
      this.abortController.signal.aborted ||
      this.previewInFlight ||
      this.audioSamples <= this.lastPreviewedSamples
    ) {
      return
    }
    this.previewInFlight = true
    const previewAbort = new AbortController()
    this.previewAbortController = previewAbort
    try {
      const target = await this.resolveTarget()
      if (!target.livePreview) {
        this.livePreviewDisabled = true
        this.cachedTarget = null
        return
      }
      if (this.finishing || this.abortController.signal.aborted || previewAbort.signal.aborted) {
        return
      }
      const chunks = this.chunks.slice()
      const snapshotSamples = this.audioSamples
      if (chunks.length === 0 || snapshotSamples <= this.lastPreviewedSamples) {
        return
      }
      this.lastPreviewedSamples = snapshotSamples
      const { form } = buildOpenAiTranscriptionForm(
        target,
        this.language,
        this.vocabulary,
        chunks,
        true
      )
      const timeout = AbortSignal.timeout(LIVE_PREVIEW_TIMEOUT_MS)
      const text = await uploadOpenAiTranscription(
        target,
        form,
        AbortSignal.any([this.abortController.signal, previewAbort.signal, timeout]),
        { [TRANSCRIPTION_PHASE_HEADER]: 'partial' }
      )
      if (
        !this.finishing &&
        !this.abortController.signal.aborted &&
        !previewAbort.signal.aborted &&
        text &&
        text !== this.lastPartialText
      ) {
        this.lastPartialText = text
        this.emittedPartial = true
        this.onPartial(text)
      }
    } catch {
      // A failed preview must not abort dictation: finish() runs the authoritative pass.
    } finally {
      if (this.previewAbortController === previewAbort) {
        this.previewAbortController = null
      }
      this.previewInFlight = false
      this.schedulePreviewIfNeeded()
    }
  }
}
