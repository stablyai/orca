import WebSocket, { type RawData } from 'ws'
import { createRoutedWebSocketAgentSelector } from '../network/websocket-proxy-route'
import { CLOUD_TRANSCRIPTION_SAMPLE_RATE } from '../../shared/speech/dictation/dictation-finish-deadlines'
import type { CloudTranscriptionTarget } from './cloud-transcription-target'
import { writePcm16Samples } from './pcm16-samples'
import { resampleToRate } from './stt-audio-resample'

// The only PCM rate the Realtime transcription API accepts.
const REALTIME_SAMPLE_RATE = 24_000
const READY_TIMEOUT_MS = 5_000
// Well inside the dictation's deadline, so a silent server still leaves time to upload.
export const REALTIME_FINISH_TIMEOUT_MS = 15_000
const MAX_EVENT_BYTES = 4 * 1024 * 1024

const agentFor = createRoutedWebSocketAgentSelector()

type ServerEvent = { type?: unknown; item_id?: unknown; transcript?: unknown }

/**
 * Sends a dictation over an OpenAI Realtime transcription socket as it is spoken. It only ever
 * yields a whole transcript or null, and on null the caller uploads the recording it still holds.
 */
export class OpenAiRealtimeTranscriptionStream {
  private socket: WebSocket | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  /** Audio spoken before the server accepted the session. */
  private queued: Float32Array[] = []
  private ready = false
  private committing = false
  private committedItemId: unknown
  private readonly transcripts = new Map<unknown, string>()
  private settled = false
  private readonly result: Promise<string | null>
  private resolve!: (text: string | null) => void

  constructor(target: Promise<CloudTranscriptionTarget>, language?: string) {
    this.result = new Promise((resolve) => {
      this.resolve = resolve
    })
    target.then(
      (resolved) => this.connect(resolved, language),
      // The upload reads the target again and reports why it can't.
      () => this.settle(null)
    )
  }

  /** Takes 16 kHz samples, the same ones the fallback upload holds. */
  send(samples: Float32Array): void {
    if (this.settled) {
      return
    }
    if (!this.ready) {
      this.queued.push(samples)
      return
    }
    const resampled = resampleToRate(samples, CLOUD_TRANSCRIPTION_SAMPLE_RATE, REALTIME_SAMPLE_RATE)
    const pcm = Buffer.alloc(resampled.length * 2)
    writePcm16Samples(new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength), resampled, 0)
    this.sendEvent({ type: 'input_audio_buffer.append', audio: pcm.toString('base64') })
  }

  finish(): Promise<string | null> {
    if (!this.settled) {
      // Not accepted yet: uploading now is quicker than waiting to find out.
      if (!this.ready) {
        this.fail('server was not ready')
      } else {
        this.committing = true
        this.timer = setTimeout(
          () => this.fail('no transcript in time'),
          REALTIME_FINISH_TIMEOUT_MS
        )
        this.sendEvent({ type: 'input_audio_buffer.commit' })
      }
    }
    return this.result
  }

  cancel(): void {
    this.settle(null)
  }

  private connect(target: CloudTranscriptionTarget, language?: string): void {
    const url = target.streamingUrl
    if (this.settled || !url) {
      this.settle(null)
      return
    }
    try {
      this.socket = new WebSocket(url, {
        agent: agentFor(url),
        headers: target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {},
        perMessageDeflate: false,
        maxPayload: MAX_EVENT_BYTES
      })
    } catch {
      this.fail('connection failed')
      return
    }
    this.timer = setTimeout(() => this.fail('server did not accept the session'), READY_TIMEOUT_MS)
    this.socket.on('open', () => {
      const transcription = {
        model: target.model,
        // Same split as the upload form: the gpt-transcribe family takes a list.
        ...(language &&
          (/^gpt-(live-)?transcribe/.test(target.model) ? { languages: [language] } : { language }))
      }
      this.sendEvent({
        type: 'session.update',
        session: {
          type: 'transcription',
          audio: {
            input: {
              format: { type: 'audio/pcm', rate: REALTIME_SAMPLE_RATE },
              transcription,
              // One turn for the whole dictation: we commit when the user stops.
              turn_detection: null
            }
          }
        }
      })
    })
    this.socket.on('message', (data) => this.receive(data))
    // Stays attached after settling: terminating a connecting socket emits one more error.
    this.socket.on('error', () => this.fail('connection failed'))
    this.socket.on('close', () => this.fail('connection closed'))
  }

  private receive(data: RawData): void {
    let event: ServerEvent | null
    try {
      event = JSON.parse(data.toString())
    } catch {
      this.fail('unreadable server event')
      return
    }
    switch (event?.type) {
      case 'session.updated':
        this.accept()
        return
      case 'input_audio_buffer.committed':
        // A turn we did not commit means the server splits audio itself; one turn would drop words.
        if (!this.committing) {
          this.fail('server committed early')
          return
        }
        this.committedItemId = event.item_id
        break
      case 'conversation.item.input_audio_transcription.completed':
        if (!this.committing || typeof event.transcript !== 'string') {
          this.fail('unexpected transcript')
          return
        }
        this.transcripts.set(event.item_id, event.transcript)
        break
      case 'conversation.item.input_audio_transcription.failed':
      case 'error':
        this.fail('server reported an error')
        return
      default:
        return
    }
    const transcript = this.transcripts.get(this.committedItemId)
    if (transcript !== undefined) {
      this.settle(transcript)
    }
  }

  private accept(): void {
    if (this.ready || this.settled) {
      return
    }
    this.ready = true
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    const queued = this.queued
    this.queued = []
    for (const samples of queued) {
      this.send(samples)
    }
  }

  private sendEvent(event: object): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(event))
    }
  }

  private fail(reason: string): void {
    if (!this.settled) {
      // A fixed reason only: server text and URLs can carry secrets.
      console.warn(`[speech] Streaming transcription unavailable (${reason}); uploading instead`)
      this.settle(null)
    }
  }

  private settle(text: string | null): void {
    if (this.settled) {
      return
    }
    this.settled = true
    this.queued = []
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.resolve(text)
    this.socket?.terminate()
  }
}
