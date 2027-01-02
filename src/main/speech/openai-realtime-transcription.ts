import type WebSocket from 'ws'
import type { RawData } from 'ws'
import { createEnvProxiedWebSocket } from '#shared/network/websocket/env-proxy-websocket-agent'
import { CLOUD_TRANSCRIPTION_SAMPLE_RATE } from '#shared/speech/dictation/dictation-finish-deadlines'
import { appendDictationText } from '#shared/speech/dictation/dictation-transcript-spacing'
import { openAiRealtimeTranscriptionUrl } from '#shared/speech/openai-compatible-endpoint'
import { createRoutedWebSocketAgentSelector } from '../network/websocket-proxy-route'
import type { CloudTranscriptionTarget } from './cloud-transcription-target'
import { encodePcm16Base64 } from './pcm16-samples'
import { resampleToRate } from './stt-audio-resample'
import { isCloudVoiceBlockedByTeam } from './voice-team-policy'

// The protocol's own pcm16 rate, which servers that ignore `sample_rate` assume.
const REALTIME_SAMPLE_RATE = 24_000
// Runs beside the recording, so a server that never answers delays nothing.
const SETUP_TIMEOUT_MS = 5_000
// In all, however much still arrives: well under the caller's deadline, so the upload behind it has time.
const FINAL_TEXT_TIMEOUT_MS = 10_000
const MAX_EVENT_BYTES = 1024 * 1024
const TRANSCRIPTION_EVENT = 'conversation.item.input_audio_transcription.'

type RealtimeEvent = { type?: unknown; item_id?: unknown } & Partial<
  Record<'delta' | 'text' | 'committed' | 'partial' | 'transcript', unknown>
>

const agentFor = createRoutedWebSocketAgentSelector()

function parseEvent(data: RawData): RealtimeEvent {
  try {
    const event: unknown = JSON.parse(String(data))
    return event && typeof event === 'object' ? event : {}
  } catch {
    return {}
  }
}

/**
 * One dictation over an OpenAI Realtime transcription socket. It never reports errors: any failure
 * makes `finish` resolve null, and the caller uploads the recording it kept.
 */
export class OpenAiRealtimeTranscription {
  private readonly socket: WebSocket
  private phase: 'opening' | 'streaming' | 'committed' | 'closed' = 'opening'
  private pending: Float32Array[] = []
  private readonly textByItem = new Map<string, string>()
  private endedTurnItself = false
  private setup: object = {}
  private commitAnswered = false
  private readonly committedItems: string[] = []
  private readonly finalTextByItem = new Map<string, string>()
  private timer: NodeJS.Timeout
  private readonly result = Promise.withResolvers<string | null>()

  constructor(
    target: CloudTranscriptionTarget,
    private readonly transcription: { model: string; language?: string; prompt?: string },
    private readonly onText: (text: string) => void
  ) {
    const url = openAiRealtimeTranscriptionUrl(target.url, target.model)
    this.socket = createEnvProxiedWebSocket(url, {
      agent: agentFor(url),
      headers: target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {},
      perMessageDeflate: false,
      maxPayload: MAX_EVENT_BYTES
    })
    this.timer = setTimeout(() => this.close(), SETUP_TIMEOUT_MS)
    this.socket.on('message', (data) => this.receive(parseEvent(data)))
    this.socket.on('error', () => this.close())
    this.socket.on('close', () => this.close())
  }

  append(samples: Float32Array): void {
    if (this.phase === 'opening') {
      this.pending.push(samples)
    } else if (this.phase === 'streaming' && samples.length > 0) {
      const audio = encodePcm16Base64(
        resampleToRate(samples, CLOUD_TRANSCRIPTION_SAMPLE_RATE, REALTIME_SAMPLE_RATE)
      )
      this.send({ type: 'input_audio_buffer.append', audio })
    }
  }

  /** The final text, or null when the recording has to be uploaded instead. */
  finish(): Promise<string | null> {
    if (this.phase !== 'streaming' || this.endedTurnItself) {
      this.close()
    } else {
      this.phase = 'committed'
      this.timer = setTimeout(() => this.close(), FINAL_TEXT_TIMEOUT_MS)
      this.send({ type: 'input_audio_buffer.commit' })
      // Servers answer in order, so this repeat's answer marks that every turn they cut was announced.
      this.send(this.setup)
    }
    return this.result.promise
  }

  /** What the server called final, for when the upload fails too; partial words may miss the end. */
  completedText(): string | undefined {
    return this.committedItems.length === 1
      ? this.finalTextByItem.get(this.committedItems[0])
      : undefined
  }

  close(): void {
    this.settle(null)
  }

  private settle(text: string | null): void {
    if (this.phase === 'closed') {
      return
    }
    this.phase = 'closed'
    this.pending = []
    clearTimeout(this.timer)
    if (text === null) {
      this.socket.terminate()
    } else {
      this.socket.close()
    }
    this.result.resolve(text)
  }

  private send(event: object): void {
    if (this.phase === 'closed') {
      return
    }
    // The setup names the user's vocabulary, so the team's rule covers every event, not only audio.
    if (isCloudVoiceBlockedByTeam()) {
      this.close()
      return
    }
    this.socket.send(JSON.stringify(event), (error) => {
      if (error) {
        this.close()
      }
    })
  }

  private receive(event: RealtimeEvent): void {
    if (this.phase === 'closed') {
      return
    }
    switch (event.type) {
      // The greeting tells which form of the protocol the server speaks.
      case 'transcription_session.created':
        this.configure({
          type: 'transcription_session.update',
          session: {
            input_audio_format: 'pcm16',
            sample_rate: REALTIME_SAMPLE_RATE,
            input_audio_transcription: this.transcription,
            turn_detection: null
          }
        })
        break
      case 'session.created':
        this.configure({
          type: 'session.update',
          session: {
            type: 'transcription',
            audio: {
              input: {
                format: { type: 'audio/pcm', rate: REALTIME_SAMPLE_RATE },
                transcription: this.transcription,
                turn_detection: null
              }
            }
          }
        })
        break
      case 'transcription_session.updated':
      case 'session.updated':
        if (this.phase === 'committed') {
          this.commitAnswered = true
          this.settleWhenFinal()
        } else {
          this.startStreaming()
        }
        break
      case 'input_audio_buffer.committed':
        this.committedItems.push(String(event.item_id))
        this.endedTurnItself ||= this.phase !== 'committed'
        break
      case `${TRANSCRIPTION_EVENT}delta`:
        this.acceptDelta(event)
        break
      case `${TRANSCRIPTION_EVENT}completed`:
        this.acceptCompleted(event)
        break
      case `${TRANSCRIPTION_EVENT}failed`:
      case 'error':
        this.close()
        break
    }
  }

  private configure(setup: object): void {
    this.setup = setup
    this.send(setup)
  }

  private startStreaming(): void {
    if (this.phase !== 'opening') {
      return
    }
    clearTimeout(this.timer)
    this.phase = 'streaming'
    const pending = this.pending
    this.pending = []
    for (const samples of pending) {
      this.append(samples)
    }
  }

  private acceptDelta(event: RealtimeEvent): void {
    const { text, committed, partial, delta } = event
    // Servers that revise earlier words send the whole turn beside the delta, which can only add.
    if (typeof text === 'string') {
      this.showItem(event, text)
    } else if (typeof committed === 'string' || typeof partial === 'string') {
      this.showItem(
        event,
        appendDictationText(
          typeof committed === 'string' ? committed : '',
          typeof partial === 'string' ? partial.trim() : ''
        )
      )
    } else if (typeof delta === 'string') {
      this.showItem(event, (this.textByItem.get(String(event.item_id)) ?? '') + delta)
    }
  }

  private acceptCompleted(event: RealtimeEvent): void {
    if (typeof event.transcript !== 'string') {
      this.close()
    } else if (this.phase === 'committed') {
      this.finalTextByItem.set(String(event.item_id), event.transcript.trim())
      this.settleWhenFinal()
    } else {
      this.endedTurnItself = true
      this.showItem(event, event.transcript)
    }
  }

  /** Only a lone turn holds the whole dictation; one the server cut itself leaves later words in another. */
  private settleWhenFinal(): void {
    if (!this.commitAnswered) {
      return
    }
    const text = this.completedText()
    if (this.committedItems.length !== 1) {
      this.close()
    } else if (text !== undefined) {
      this.settle(text)
    }
  }

  private showItem(event: RealtimeEvent, text: string): void {
    this.textByItem.set(String(event.item_id), text)
    let shown = ''
    for (const item of this.textByItem.values()) {
      shown = appendDictationText(shown, item.trim())
    }
    this.onText(shown)
  }
}
