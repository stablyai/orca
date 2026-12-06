import { getMainHttpClient } from '../network/http-client'
import { resampleToRate } from './stt-audio-resample'
import type { CloudTranscriptionTarget } from './cloud-transcription-target'
import {
  CLOUD_TRANSCRIPTION_SAMPLE_RATE,
  MAX_CLOUD_TRANSCRIPTION_SECONDS,
  cloudTranscriptionTimeoutMs
} from '../../shared/speech/dictation/dictation-finish-deadlines'

const MAX_CLOUD_AUDIO_SAMPLES = MAX_CLOUD_TRANSCRIPTION_SECONDS * CLOUD_TRANSCRIPTION_SAMPLE_RATE
const DEFAULT_LIVE_PREVIEW_INTERVAL_MS = 1_500
const DEFAULT_MIN_LIVE_PREVIEW_SAMPLES = CLOUD_TRANSCRIPTION_SAMPLE_RATE / 2
const LIVE_PREVIEW_TIMEOUT_MS = 10_000

export const TRANSCRIPTION_PHASE_HEADER = 'X-Orca-Transcription-Phase'

export type OpenAiTranscriptionSessionOptions = {
  onPartial?: (text: string) => void
  previewIntervalMs?: number
  minPreviewSamples?: number
}

export type OpenAiTranscriptionResponse = {
  text?: unknown
  error?: {
    message?: unknown
  }
}

export function sanitizeOpenAiTranscriptionErrorMessage(message: string, apiKey = ''): string {
  if (/incorrect api key provided:/i.test(message)) {
    return 'Incorrect OpenAI API key provided.'
  }

  // Other providers' keys have other shapes, so also redact the exact key sent (unless it's a placeholder like "x").
  const sanitized = (apiKey.length >= 8 ? message.split(apiKey).join('[redacted]') : message)
    .replace(/\bsk-[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .trim()

  return sanitized || 'Transcription request failed'
}

function writePcm16Samples(view: DataView, samples: Float32Array, offset: number): void {
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    const value = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff
    view.setInt16(offset + i * 2, Math.round(value), true)
  }
}

function encodePcm16Wav(chunks: Float32Array[], sampleRate: number): Buffer<ArrayBuffer> {
  const dataBytes = chunks.reduce((sum, chunk) => sum + chunk.length, 0) * 2
  const buffer = Buffer.alloc(44 + dataBytes)

  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataBytes, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataBytes, 40)

  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  let offset = 44
  for (const samples of chunks) {
    writePcm16Samples(view, samples, offset)
    offset += samples.length * 2
  }

  return buffer
}

/** The one request both transcription and the key check send; the main HTTP client follows the app's proxy. */
export function postOpenAiTranscription(
  url: string,
  apiKey: string,
  form: FormData,
  signal: AbortSignal,
  extraHeaders?: Record<string, string>
): Promise<Response> {
  return getMainHttpClient().fetch(url, {
    method: 'POST',
    // Bearer auth only: keep the provider's cookies out of the shared desktop session.
    headers: {
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      ...extraHeaders
    },
    credentials: 'omit',
    signal,
    body: form
  })
}

export function readOpenAiErrorMessage(
  data: OpenAiTranscriptionResponse,
  apiKey = ''
): string | undefined {
  return typeof data.error?.message === 'string'
    ? sanitizeOpenAiTranscriptionErrorMessage(data.error.message, apiKey)
    : undefined
}

// gpt-transcribe takes a list of expected languages in place of the singular field others use.
function languageField(model: string): string {
  return /^gpt-(live-)?transcribe/.test(model) ? 'languages[]' : 'language'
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
    const form = this.buildForm(target, chunks)
    const extraHeaders = target.livePreview ? { [TRANSCRIPTION_PHASE_HEADER]: 'final' } : undefined
    const timeout = AbortSignal.timeout(cloudTranscriptionTimeoutMs(totalSamples))
    try {
      return await upload(
        target,
        form,
        AbortSignal.any([this.abortController.signal, timeout]),
        extraHeaders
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

  private buildForm(target: CloudTranscriptionTarget, chunks: Float32Array[]): FormData {
    const wav = encodePcm16Wav(chunks, CLOUD_TRANSCRIPTION_SAMPLE_RATE)
    // No response_format: JSON is the default everywhere, and not every provider accepts the field.
    const form = new FormData()
    form.append('model', target.model)
    if (this.language) {
      form.append(languageField(target.model), this.language)
    }
    // A named WAV blob satisfies multipart uploads without temporary files.
    form.append('file', new Blob([wav], { type: 'audio/wav' }), 'dictation.wav')
    return form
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
      const form = this.buildForm(target, chunks)
      const timeout = AbortSignal.timeout(LIVE_PREVIEW_TIMEOUT_MS)
      const text = await upload(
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
      // Transient preview failures must not abort dictation; finish() runs the authoritative pass.
    } finally {
      if (this.previewAbortController === previewAbort) {
        this.previewAbortController = null
      }
      this.previewInFlight = false
      this.schedulePreviewIfNeeded()
    }
  }
}

async function upload(
  target: CloudTranscriptionTarget,
  form: FormData,
  signal: AbortSignal,
  extraHeaders?: Record<string, string>
): Promise<string> {
  const response = await postOpenAiTranscription(
    target.url,
    target.apiKey,
    form,
    signal,
    extraHeaders
  )
  const data = (await response.json().catch(() => ({}))) as OpenAiTranscriptionResponse
  const error = readOpenAiErrorMessage(data, target.apiKey)
  if (!response.ok) {
    throw new Error(`${target.label} transcription failed: ${error ?? response.statusText}`)
  }
  if (typeof data.text === 'string') {
    return data.text.trim()
  }
  throw new Error(error ?? `${target.label} transcription response did not include text`)
}
