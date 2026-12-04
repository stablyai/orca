import { WebSocket, type RawData } from 'ws'
import { appendDictationText } from '../../shared/speech/dictation/dictation-transcript-spacing'
import {
  CLOUD_TRANSCRIPTION_SAMPLE_RATE,
  MAX_CLOUD_TRANSCRIPTION_SECONDS
} from '../../shared/speech/dictation/dictation-finish-deadlines'
import type { CloudDictationSession } from './cloud-dictation-session'
import { sanitizeOpenAiTranscriptionErrorMessage } from './openai-transcription-client'
import {
  SONIOX_MAX_BUFFERED_BYTES,
  closeSonioxSocket,
  encodePcm16Le,
  isSonioxControlToken,
  openSonioxWebSocket,
  parseSonioxFrame,
  sonioxErrorMessage,
  sonioxFinishTimeoutMs,
  sonioxHttpStatusFromError,
  sonioxStreamConfig
} from './soniox-protocol'
import { resampleToRate } from './stt-audio-resample'
import type { SttEventSink } from './stt-service'

const MAX_CLOUD_AUDIO_SAMPLES = MAX_CLOUD_TRANSCRIPTION_SECONDS * CLOUD_TRANSCRIPTION_SAMPLE_RATE

export type SonioxRealtimeSessionOptions = {
  readApiKey: () => Promise<string>
  language?: string
  terms?: readonly string[]
  sink: SttEventSink
  onFailure: (error: string) => void
  isCanceled?: () => boolean
  url?: string
}

type FinishWaiter = {
  promise: Promise<string>
  resolve: (text: string) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class SonioxRealtimeSession implements CloudDictationSession {
  private ws: WebSocket | null = null
  private apiKey = ''
  private pendingFrames: Buffer[] = []
  private pendingBytes = 0
  private audioSamples = 0
  private finalized = ''
  private finishedSegments = ''
  private lastPartial = ''
  private endSent = false
  private settled = false
  private finishWaiter: FinishWaiter | null = null

  constructor(private readonly options: SonioxRealtimeSessionOptions) {}

  async start(): Promise<void> {
    const apiKey = (await this.options.readApiKey()).trim()
    if (!apiKey) {
      throw new Error('Soniox API key is not configured')
    }
    if (this.settled || this.options.isCanceled?.()) {
      return
    }
    this.apiKey = apiKey
    const ws = openSonioxWebSocket(apiKey, this.options.url)
    this.ws = ws
    ws.on('open', () => this.handleOpen(ws))
    ws.on('message', (raw) => this.handleMessage(ws, raw))
    ws.on('error', (error) => this.handleSocketError(ws, error))
    ws.on('close', (code, reason) => this.handleClose(ws, code, reason))
  }

  feedAudio(samples: Float32Array, sampleRate: number): boolean {
    const room = MAX_CLOUD_AUDIO_SAMPLES - this.audioSamples
    if (this.settled || this.endSent || room <= 0 || samples.length === 0) {
      return false
    }
    const normalized = resampleToRate(samples, sampleRate, CLOUD_TRANSCRIPTION_SAMPLE_RATE)
    const kept = normalized.length > room ? normalized.subarray(0, room) : normalized
    if (kept.length === 0) {
      return false
    }
    this.audioSamples += kept.length
    const pcm = encodePcm16Le(kept)
    const ws = this.ws
    if (ws?.readyState === WebSocket.OPEN) {
      this.sendBinaryFrame(ws, pcm)
    } else if (!this.settled) {
      if (this.pendingBytes + pcm.byteLength > SONIOX_MAX_BUFFERED_BYTES) {
        this.fail('Soniox audio upload fell behind. Check your connection and try again.')
        return false
      }
      this.pendingFrames.push(pcm)
      this.pendingBytes += pcm.byteLength
    }
    return this.audioSamples === MAX_CLOUD_AUDIO_SAMPLES
  }

  finish(): Promise<string> {
    if (this.settled) {
      return Promise.resolve('')
    }
    if (this.finishWaiter) {
      return this.finishWaiter.promise
    }
    this.endSent = true
    const ws = this.ws
    if (
      this.audioSamples === 0 ||
      !ws ||
      ws.readyState === WebSocket.CLOSING ||
      ws.readyState === WebSocket.CLOSED
    ) {
      const remaining = this.takeRemainingFinalized()
      this.settled = true
      this.close(false)
      return Promise.resolve(remaining)
    }
    const timeoutMs = sonioxFinishTimeoutMs(this.pendingBytes + ws.bufferedAmount)
    const { promise, resolve, reject } = Promise.withResolvers<string>()
    const timer = setTimeout(
      () => this.fail('Soniox transcription timed out. Check your connection and try again.'),
      timeoutMs
    )
    timer.unref?.()
    this.finishWaiter = { promise, resolve, reject, timer }
    if (ws.readyState === WebSocket.OPEN) {
      this.sendEndOfStream(ws)
    }
    return promise
  }

  cancel(): void {
    if (this.settled) {
      return
    }
    this.settled = true
    this.finalized = ''
    this.finishedSegments = ''
    this.lastPartial = ''
    const waiter = this.takeFinishWaiter()
    this.close(true)
    waiter?.resolve('')
  }

  private handleOpen(ws: WebSocket): void {
    if (this.ws !== ws || this.settled) {
      return
    }
    try {
      ws.send(JSON.stringify(sonioxStreamConfig(this.options.language, this.options.terms)))
    } catch (error) {
      this.handleSocketError(ws, error)
      return
    }
    const frames = this.pendingFrames
    this.pendingFrames = []
    this.pendingBytes = 0
    for (const frame of frames) {
      if (!this.sendBinaryFrame(ws, frame)) {
        return
      }
    }
    if (this.endSent) {
      this.sendEndOfStream(ws)
    }
  }

  private handleMessage(ws: WebSocket, raw: RawData): void {
    if (this.ws !== ws || this.settled) {
      return
    }
    const frame = parseSonioxFrame(raw)
    if (!frame) {
      return
    }
    if (frame.error_code !== undefined || frame.error_message !== undefined) {
      this.fail(sonioxErrorMessage(frame.error_code, frame.error_message, this.apiKey))
      return
    }
    let tentative = ''
    for (const token of frame.tokens ?? []) {
      if (token.text === '<end>') {
        this.handleEndpoint()
      } else if (token.text && !isSonioxControlToken(token.text)) {
        if (token.is_final) {
          this.finalized += token.text
        } else {
          tentative += token.text
        }
      }
    }
    if (!this.endSent) {
      const live = (this.finalized + tentative).trim()
      if (live !== this.lastPartial) {
        this.lastPartial = live
        this.options.sink({ type: 'partial', text: live })
      }
    }
    if (frame.finished) {
      const remaining = this.takeRemainingFinalized()
      this.settled = true
      const waiter = this.takeFinishWaiter()
      this.close(false)
      if (waiter) {
        waiter.resolve(remaining)
      } else if (remaining) {
        this.options.sink({ type: 'final', text: remaining })
      }
    }
  }

  private handleEndpoint(): void {
    const text = this.finalized.trim()
    this.finalized = ''
    this.lastPartial = ''
    if (!text) {
      return
    }
    if (this.endSent) {
      this.finishedSegments = appendDictationText(this.finishedSegments, text)
    } else {
      this.options.sink({ type: 'final', text })
    }
  }

  private handleSocketError(ws: WebSocket, error: unknown): void {
    if (this.ws !== ws || this.settled) {
      return
    }
    const status = sonioxHttpStatusFromError(error)
    if (status !== undefined) {
      this.fail(sonioxErrorMessage(status, undefined, this.apiKey))
      return
    }
    this.fail(`Soniox connection error: ${error instanceof Error ? error.message : String(error)}`)
  }

  private handleClose(ws: WebSocket, code: number, reason: Buffer): void {
    if (this.ws !== ws || this.settled) {
      return
    }
    const reasonText = reason.toString('utf8').trim()
    this.fail(
      reasonText
        ? `Soniox connection closed (${code}): ${reasonText}`
        : `Soniox connection closed unexpectedly (${code}).`
    )
  }

  private sendBinaryFrame(ws: WebSocket, pcm: Buffer): boolean {
    if (ws.bufferedAmount + pcm.byteLength > SONIOX_MAX_BUFFERED_BYTES) {
      this.fail('Soniox audio upload fell behind. Check your connection and try again.')
      return false
    }
    try {
      ws.send(pcm)
      return true
    } catch (error) {
      this.handleSocketError(ws, error)
      return false
    }
  }

  private sendEndOfStream(ws: WebSocket): void {
    try {
      ws.send('')
    } catch (error) {
      this.handleSocketError(ws, error)
    }
  }

  private takeRemainingFinalized(): string {
    const tail = this.finalized.trim()
    this.finalized = ''
    const combined = tail ? appendDictationText(this.finishedSegments, tail) : this.finishedSegments
    this.finishedSegments = ''
    this.lastPartial = ''
    return combined.trim()
  }

  private takeFinishWaiter(): FinishWaiter | null {
    const waiter = this.finishWaiter
    if (!waiter) {
      return null
    }
    this.finishWaiter = null
    clearTimeout(waiter.timer)
    return waiter
  }

  private fail(message: string): void {
    if (this.settled) {
      return
    }
    this.settled = true
    const safeMessage = sanitizeOpenAiTranscriptionErrorMessage(message, this.apiKey)
    const committed = this.takeRemainingFinalized()
    if (committed) {
      this.options.sink({ type: 'final', text: committed })
    }
    const waiter = this.takeFinishWaiter()
    this.close(true)
    if (waiter) {
      waiter.reject(new Error(safeMessage))
    } else {
      this.options.onFailure(safeMessage)
    }
  }

  private close(terminate: boolean): void {
    const ws = this.ws
    this.ws = null
    this.pendingFrames = []
    this.pendingBytes = 0
    closeSonioxSocket(ws, terminate)
  }
}
