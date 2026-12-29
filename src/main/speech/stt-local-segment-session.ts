import type { Agent } from 'undici'
import {
  CLOUD_TRANSCRIPTION_SAMPLE_RATE as RATE,
  MAX_CLOUD_TRANSCRIPTION_SECONDS,
  cloudTranscriptionTimeoutMs
} from '#shared/speech/dictation/dictation-finish-deadlines'
import { appendDictationText } from '#shared/speech/dictation/dictation-transcript-spacing'
import { CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR } from '#shared/speech/dictation/host-dictation-error-messages'
import { isLoopbackTranscriptionEndpoint } from '#shared/speech/openai-compatible-endpoint'
import type { CloudTranscriptionTarget } from './cloud-transcription-target'
import { OpenAiTranscriptionSession } from './openai-transcription-client'
import { resampleToRate } from './stt-audio-resample'
import { joinAudio, OfflineAudioChunker } from './stt-offline-audio-chunker'
import { assertTeamAllowsCloudVoice } from './voice-team-policy'

const FRAME_SAMPLES = RATE / 50
const PAUSE_FRAMES = 30
const PAUSE_RMS = 0.008
const MAX_SEGMENT_SECONDS = 12
// Reserve the rest of the single Stop allowance for a full-recording fallback.
const SEGMENT_DRAIN_MS = 5_000

let directAgent: Promise<Agent> | undefined

async function postLocalSegment(
  url: string,
  apiKey: string,
  body: FormData,
  signal: AbortSignal,
  beforeSend?: () => Promise<void>
): Promise<Response> {
  // Audio for the loopback mode must never follow app proxies or HTTP redirects.
  directAgent ??= import('undici/lib/dispatcher/agent.js').then(({ default: Agent }) => new Agent())
  const dispatcher = await directAgent
  await beforeSend?.()
  signal.throwIfAborted()
  assertTeamAllowsCloudVoice()
  const init = {
    method: 'POST',
    headers: apiKey ? new Headers({ Authorization: `Bearer ${apiKey}` }) : undefined,
    redirect: 'error' as const,
    dispatcher,
    body,
    signal
  }
  return globalThis.fetch(url, init)
}

function sameAuthorizedTarget(
  initial: CloudTranscriptionTarget,
  current: CloudTranscriptionTarget
): boolean {
  return (
    current.streamLocalSegments === true &&
    isLoopbackTranscriptionEndpoint(current.url) &&
    current.url === initial.url &&
    current.model === initial.model &&
    current.apiKey === initial.apiKey
  )
}

export async function createCompatibleTranscriptionSession(
  readTarget: () => Promise<CloudTranscriptionTarget>,
  language: string | undefined,
  onPartial: (text: string) => void
): Promise<OpenAiTranscriptionSession | LocalSegmentTranscriptionSession> {
  if (process.versions.bun) {
    return new OpenAiTranscriptionSession(readTarget, language)
  }
  try {
    const target = await readTarget()
    if (target.streamLocalSegments === true && isLoopbackTranscriptionEndpoint(target.url)) {
      return new LocalSegmentTranscriptionSession(target, language, onPartial, readTarget)
    }
  } catch (error) {
    if (error instanceof Error && error.message === CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR) {
      throw error
    }
  }
  return new OpenAiTranscriptionSession(readTarget, language)
}

/** Independently decodes pause-delimited WAVs on a local compatible server while capture continues. */
export class LocalSegmentTranscriptionSession {
  private readonly audio = new OfflineAudioChunker(RATE, MAX_SEGMENT_SECONDS)
  private readonly fullRecording: OpenAiTranscriptionSession
  private readonly stopController = new AbortController()
  private unscored = new Float32Array(0)
  private capturedSamples = 0
  private quietFrames = 0
  private silentFrames = 0
  private heardLoudAudio = false
  private finished = false
  private canceled = false
  private segmentFailed = false
  private text = ''
  private active: OpenAiTranscriptionSession | undefined
  private queue = Promise.resolve()

  constructor(
    private readonly target: CloudTranscriptionTarget,
    private readonly language: string | undefined,
    private readonly onPartial: (text: string) => void,
    private readonly readTarget: () => Promise<CloudTranscriptionTarget> = async () => target
  ) {
    if (!isLoopbackTranscriptionEndpoint(target.url)) {
      throw new Error('Segment transcription requires a loopback HTTP endpoint')
    }
    this.fullRecording = this.createDecode()
  }

  feedAudio(samples: Float32Array, sampleRate: number): boolean {
    const limit = MAX_CLOUD_TRANSCRIPTION_SECONDS * RATE
    if (this.finished || this.canceled || this.capturedSamples >= limit) {
      return false
    }
    const kept = resampleToRate(samples, sampleRate, RATE).subarray(0, limit - this.capturedSamples)
    this.capturedSamples += kept.length
    this.fullRecording.feedAudio(kept, RATE)
    if (this.segmentFailed) {
      return this.capturedSamples === limit
    }
    const frames = joinAudio([this.unscored, kept])
    let offset = 0
    for (; offset + FRAME_SAMPLES <= frames.length; offset += FRAME_SAMPLES) {
      this.acceptFrame(frames.subarray(offset, offset + FRAME_SAMPLES))
    }
    this.unscored = frames.slice(offset)
    return this.capturedSamples === limit
  }

  async finish(): Promise<string> {
    if (this.canceled) {
      return ''
    }
    this.finished = true
    const budget = cloudTranscriptionTimeoutMs(this.capturedSamples)
    const stopBy = performance.now() + budget
    const timeoutError = new Error(`${this.target.label} transcription timed out.`)
    const { signal } = this.stopController
    const deadline = setTimeout(() => this.stopController.abort(timeoutError), budget)
    const { promise: stopped, reject } = Promise.withResolvers<never>()
    const onAbort = (): void => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    const checkDeadline = (): void => {
      if (performance.now() >= stopBy) {
        this.stopController.abort(timeoutError)
      }
      signal.throwIfAborted()
    }
    const { promise: drainExpired, resolve: endDrain } = Promise.withResolvers<boolean>()
    const drainTimer = setTimeout(() => endDrain(false), SEGMENT_DRAIN_MS)
    try {
      if (this.unscored.length > 0) {
        this.acceptFrame(this.unscored)
        this.unscored = new Float32Array(0)
      }
      this.cut()
      const drained = await Promise.race([this.queue.then(() => true), drainExpired, stopped])
      checkDeadline()
      if (!drained) {
        this.failSegments()
        this.active?.cancel()
      }
      const text = this.segmentFailed
        ? await Promise.race([this.fullRecording.finish(signal), stopped])
        : this.text
      checkDeadline()
      return text
    } catch (error) {
      if (this.canceled) {
        return ''
      }
      throw error
    } finally {
      clearTimeout(drainTimer)
      clearTimeout(deadline)
      signal.removeEventListener('abort', onAbort)
      this.active?.cancel()
      this.fullRecording.cancel()
    }
  }

  cancel(): void {
    this.canceled = true
    this.stopController.abort()
    this.active?.cancel()
    this.fullRecording.cancel()
    this.audio.flush()
    this.unscored = new Float32Array(0)
  }

  private acceptFrame(frame: Float32Array): void {
    let squared = 0
    for (const sample of frame) {
      squared += sample * sample
    }
    const loud = squared >= frame.length * PAUSE_RMS ** 2
    this.heardLoudAudio ||= loud
    this.quietFrames = loud ? 0 : this.quietFrames + 1
    this.silentFrames = squared === 0 ? this.silentFrames + 1 : 0
    for (const segment of this.audio.push(frame)) {
      this.enqueueAudible(segment)
    }
    if (
      this.silentFrames >= PAUSE_FRAMES ||
      (this.heardLoudAudio && this.quietFrames >= PAUSE_FRAMES)
    ) {
      this.cut()
    }
  }

  private cut(): void {
    this.enqueueAudible(this.audio.flush())
    this.heardLoudAudio = false
    this.quietFrames = 0
    this.silentFrames = 0
  }

  private enqueueAudible(segment: Float32Array | null): void {
    // The energy threshold picks cut points. Only digital silence can be dropped outright.
    if (segment?.some((sample) => sample !== 0)) {
      this.enqueue(segment)
    }
  }

  private async assertAuthorizedTarget(): Promise<void> {
    assertTeamAllowsCloudVoice()
    const current = await this.readTarget()
    if (!sameAuthorizedTarget(this.target, current)) {
      throw new Error('The OpenAI-compatible speech provider changed during recording')
    }
  }

  private createDecode(): OpenAiTranscriptionSession {
    return new OpenAiTranscriptionSession(
      () => this.target,
      this.language,
      [],
      (url, apiKey, body, signal) =>
        postLocalSegment(url, apiKey, body, signal, () => this.assertAuthorizedTarget())
    )
  }

  private failSegments(): void {
    this.segmentFailed = true
    if (this.text && !this.canceled) {
      this.text = ''
      this.onPartial('')
    }
  }

  private enqueue(segment: Float32Array): void {
    this.queue = this.queue.then(async () => {
      if (this.canceled || this.segmentFailed) {
        return
      }
      const decode = this.createDecode()
      this.active = decode
      try {
        decode.feedAudio(segment, RATE)
        const text = await decode.finish()
        if (text && !this.canceled && !this.segmentFailed) {
          this.text = appendDictationText(this.text, text)
          if (!this.finished) {
            this.onPartial(this.text)
          }
        }
      } catch {
        if (!this.canceled) {
          this.failSegments()
        }
      } finally {
        this.active = undefined
      }
    })
  }
}
