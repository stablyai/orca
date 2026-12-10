import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import WebSocket, { type RawData } from 'ws'
import { RoutedWebSocketAgent } from '../../shared/network/websocket/routed-websocket-agent'
import { cloudTranscriptionTimeoutMs } from '../../shared/speech/dictation/dictation-finish-deadlines'
import type { DoubaoSpeechCredentials } from '../../shared/speech/speech-types'
import { resolveWebSocketProxy } from '../network/websocket-proxy-route'
import type { SttEventSink } from './stt-service'
import type { CloudDictationSession } from './cloud-dictation-session'
import { DoubaoSaucAudioStream } from './doubao-sauc-audio-stream'
import {
  buildDoubaoSaucRequest,
  decodeDoubaoSaucFrame,
  DOUBAO_SAUC_ENDPOINT,
  doubaoSaucHeaders,
  encodeDoubaoFullClientRequest,
  sanitizeDoubaoSpeechError
} from './doubao-sauc-protocol'
import { DoubaoSaucTranscript } from './doubao-sauc-transcript'

const MAX_SERVER_FRAME_BYTES = 1024 * 1024
const HANDSHAKE_TIMEOUT_MS = 10_000

type FinishWaiter = {
  resolve: () => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export type DoubaoRealtimeSessionOptions = {
  credentials: DoubaoSpeechCredentials
  language?: string
  vocabulary: readonly string[]
  sink: SttEventSink
  onFailure: (error: string) => void
  endpoint?: string
  finishTimeoutMs?: number
}

export class DoubaoRealtimeSession implements CloudDictationSession {
  readonly ready: Promise<void>
  private readonly socket: WebSocket
  private readonly agent: RoutedWebSocketAgent
  private readonly options: DoubaoRealtimeSessionOptions
  private readonly transcript: DoubaoSaucTranscript
  private readonly audio: DoubaoSaucAudioStream
  private readonly connectId = randomUUID()
  private readonly requestId = randomUUID()
  private readonly readyResolve: () => void
  private readonly readyReject: (error: Error) => void
  private finishWaiter: FinishWaiter | null = null
  private finishPromise: Promise<void> | null = null
  private messageQueue: Promise<void> = Promise.resolve()
  private closeTimer: ReturnType<typeof setTimeout> | null = null
  private accepting = true
  private settled = false
  private canceled = false

  constructor(options: DoubaoRealtimeSessionOptions) {
    this.options = options
    this.transcript = new DoubaoSaucTranscript(options.sink)
    let resolveReady!: () => void
    let rejectReady!: (error: Error) => void
    this.ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })
    this.readyResolve = resolveReady
    this.readyReject = rejectReady
    const endpoint = options.endpoint ?? DOUBAO_SAUC_ENDPOINT
    this.agent = new RoutedWebSocketAgent({
      secure: endpoint.startsWith('wss:'),
      resolveProxy: resolveWebSocketProxy
    })
    this.socket = new WebSocket(endpoint, {
      agent: this.agent,
      headers: doubaoSaucHeaders(options.credentials, this.connectId, this.requestId),
      perMessageDeflate: false,
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
      maxPayload: MAX_SERVER_FRAME_BYTES
    })
    this.audio = new DoubaoSaucAudioStream(this.socket, (error) => this.fail(error))
    this.socket.on('open', this.handleOpen)
    this.socket.on('message', this.handleMessage)
    this.socket.on('error', this.handleError)
    this.socket.on('unexpected-response', this.handleUnexpectedResponse)
    this.socket.on('close', this.handleClose)
  }

  feedAudio(samples: Float32Array, sampleRate: number): boolean {
    if (!this.accepting || this.settled) {
      return false
    }
    return this.audio.feedAudio(samples, sampleRate)
  }

  finish(): Promise<void> {
    if (this.finishPromise) {
      return this.finishPromise
    }
    if (this.canceled || this.settled) {
      return Promise.resolve()
    }
    this.accepting = false
    const timeoutMs =
      this.options.finishTimeoutMs ?? cloudTranscriptionTimeoutMs(this.audio.audioSamples)
    this.finishPromise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail('Doubao transcription timed out while waiting for final results.')
      }, timeoutMs)
      this.finishWaiter = { resolve, reject, timer }
      void this.ready.then(
        () => this.audio.finish(),
        (error: unknown) => this.fail(this.errorText(error))
      )
    })
    return this.finishPromise
  }

  cancel(): void {
    if (this.settled) {
      return
    }
    this.canceled = true
    this.settled = true
    this.accepting = false
    this.audio.cancel()
    const waiter = this.clearFinishWaiter()
    waiter?.resolve()
    this.readyReject(new Error('dictation_canceled'))
    this.closeSocket(false, 'Dictation canceled')
  }

  private readonly handleOpen = (): void => {
    void this.sendInitialRequest()
  }

  private async sendInitialRequest(): Promise<void> {
    if (this.settled) {
      return
    }
    try {
      const request = buildDoubaoSaucRequest({
        connectId: this.connectId,
        language: this.options.language,
        vocabulary: this.options.vocabulary
      })
      const frame = await encodeDoubaoFullClientRequest(request)
      if (this.settled) {
        return
      }
      this.socket.send(frame)
      this.audio.open()
      this.readyResolve()
    } catch (error) {
      this.fail(this.errorText(error))
    }
  }

  private readonly handleMessage = (data: RawData): void => {
    this.messageQueue = this.messageQueue.then(() => this.consumeMessage(data))
  }

  private async consumeMessage(data: RawData): Promise<void> {
    if (this.settled) {
      return
    }
    try {
      const bytes = Buffer.isBuffer(data)
        ? data
        : data instanceof ArrayBuffer
          ? Buffer.from(data)
          : Buffer.concat(data)
      const frame = await decodeDoubaoSaucFrame(bytes)
      if (this.settled) {
        return
      }
      if (frame.messageType === 0xf) {
        this.fail(
          `Doubao transcription failed (${frame.errorCode ?? 'unknown'}): ${String(frame.payload)}`
        )
        return
      }
      const result = this.transcript.consume(frame.payload)
      if (result.error) {
        this.fail(result.error)
      } else if (frame.isLastPackage || result.isLastPackage) {
        this.completeFinish()
      }
    } catch (error) {
      this.fail(this.errorText(error))
    }
  }

  private readonly handleError = (error: Error): void => {
    this.fail(`Doubao connection error: ${error.message}`)
  }

  private readonly handleClose = (code: number, reason: Buffer): void => {
    this.clearCloseTimer()
    this.agent.destroy()
    const detail = reason.toString('utf8').trim()
    this.messageQueue = this.messageQueue.then(() => {
      if (this.settled) {
        return
      }
      this.fail(
        detail
          ? `Doubao connection closed (${code}): ${detail}`
          : `Doubao connection closed unexpectedly (${code}).`
      )
    })
  }

  private readonly handleUnexpectedResponse = (
    _request: unknown,
    response: IncomingMessage
  ): void => {
    const status = response.statusCode ?? 0
    const detail =
      status === 401 || status === 403
        ? 'Authentication was rejected.'
        : 'Check the resource ID and account billing.'
    this.fail(`Doubao rejected the connection (${status}). ${detail}`)
  }

  private completeFinish(): void {
    if (this.settled) {
      return
    }
    this.settled = true
    const waiter = this.clearFinishWaiter()
    this.closeSocket(false, 'Dictation finished')
    waiter?.resolve()
  }

  private fail(message: string): void {
    if (this.settled || this.canceled) {
      return
    }
    this.settled = true
    this.accepting = false
    this.audio.cancel()
    this.transcript.clearPartial()
    const safe = sanitizeDoubaoSpeechError(
      message || 'Doubao transcription failed',
      this.options.credentials
    )
    const waiter = this.clearFinishWaiter()
    this.readyReject(new Error(safe))
    this.closeSocket(true, 'Dictation failed')
    if (waiter) {
      waiter.reject(new Error(safe))
    } else {
      this.options.onFailure(safe)
    }
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
  }

  private clearFinishWaiter(): FinishWaiter | null {
    const waiter = this.finishWaiter
    if (waiter) {
      clearTimeout(waiter.timer)
      this.finishWaiter = null
    }
    return waiter
  }

  private clearCloseTimer(): void {
    if (this.closeTimer) {
      clearTimeout(this.closeTimer)
      this.closeTimer = null
    }
  }

  private closeSocket(terminate: boolean, reason: string): void {
    if (this.socket.readyState === WebSocket.OPEN && !terminate) {
      this.socket.close(1000, reason)
      this.closeTimer = setTimeout(() => this.socket.terminate(), 1_000)
      this.closeTimer.unref?.()
    } else if (this.socket.readyState !== WebSocket.CLOSED) {
      this.socket.terminate()
      this.agent.destroy()
    } else {
      this.agent.destroy()
    }
  }
}
