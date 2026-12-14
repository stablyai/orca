// Host-side Gemini 4 Live WebSocket call controller, isolated per chat session.

import WebSocket, { type RawData } from 'ws'
import {
  GEMINI_LIVE_OUTPUT_SAMPLE_RATE,
  type AgentSessionGeminiLiveEvent,
  type GeminiLiveVoiceName
} from '../../../../shared/agent-session/gemini-live-voice'
import type { AgentSessionVoiceEndReason } from '../../../../shared/agent-session/agent-session-voice-conversation'
import { GeminiLiveCaptionTracker } from './gemini-live-captions'
import { readGeminiLiveSessionContext, type GeminiLiveContextHost } from './gemini-live-context'
import {
  GeminiLiveDelegationManager,
  type GeminiLiveDelegationHost
} from './gemini-live-delegation'
import {
  buildGeminiLiveAudioInputMessage,
  buildGeminiLiveAudioStreamEndMessage,
  buildGeminiLiveSetupMessage,
  buildGeminiLiveToolResponseMessage,
  decodeGeminiLiveRawMessage,
  DELEGATE_TO_CHAT_AGENT_TOOL_NAME,
  GEMINI_LIVE_WS_URL,
  parseGeminiLiveServerMessage,
  type GeminiLiveFunctionCall
} from './gemini-live-protocol'

const MAX_SOCKET_BUFFERED_BYTES = 256 * 1024

export type GeminiLiveSocketLike = {
  readonly readyState: number
  readonly bufferedAmount: number
  send(data: string): void
  close(code?: number, reason?: string): void
  on(event: 'open', listener: () => void): unknown
  on(event: 'message', listener: (data: RawData | string) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'close', listener: (code: number, reason: Buffer) => void): unknown
}

export type GeminiLiveHost = GeminiLiveContextHost &
  GeminiLiveDelegationHost & {
    sessionAgent: (sessionId: string) => string | null
  }

export type GeminiLiveSessionDeps = {
  readApiKey?: () => Promise<string>
  createSocket?: (url: string, headers: Record<string, string>) => GeminiLiveSocketLike
  now?: () => number
  setupTimeoutMs?: number
}

export type GeminiLiveInputPayload =
  | { kind: 'audio'; pcmBase64: string }
  | { kind: 'audio-stream-end' }
  | { kind: 'cancel-delegation' }

export class ActiveGeminiLiveCall {
  private socket: GeminiLiveSocketLike | null = null
  private setupTimer: ReturnType<typeof setTimeout> | null = null
  private ready = false
  private ended = false
  private readonly captions: GeminiLiveCaptionTracker
  private readonly delegations: GeminiLiveDelegationManager

  constructor(
    readonly sessionId: string,
    readonly callId: string,
    private readonly voice: GeminiLiveVoiceName,
    private readonly host: GeminiLiveHost,
    private readonly deps: Required<GeminiLiveSessionDeps>,
    private readonly emit: (event: AgentSessionGeminiLiveEvent) => void,
    private readonly onClosed: () => void
  ) {
    this.captions = new GeminiLiveCaptionTracker(host, sessionId, callId, deps.now, (event) => {
      if (!this.ended) {
        this.emit(event)
      }
    })
    this.delegations = new GeminiLiveDelegationManager(
      host,
      sessionId,
      (toolCallId, status, summary) => {
        if (!this.ended) {
          this.emit({
            type: 'delegation',
            callId: toolCallId,
            status,
            ...(summary ? { summary } : {})
          })
        }
      }
    )
  }

  async start(): Promise<void> {
    let apiKey: string
    try {
      apiKey = (await this.deps.readApiKey()).trim()
    } catch (error) {
      const keychainUnavailable = error instanceof Error && /keychain/i.test(error.message)
      this.refuse(keychainUnavailable ? 'keychain-unavailable' : 'api-key-missing')
      return
    }
    if (!apiKey) {
      this.refuse('api-key-missing')
      return
    }
    const history = await readGeminiLiveSessionContext(this.host, this.sessionId)
    if (this.ended) {
      return
    }
    const agentLabel = this.host.sessionAgent(this.sessionId) ?? 'chat agent'
    let socket: GeminiLiveSocketLike
    try {
      socket = this.deps.createSocket(GEMINI_LIVE_WS_URL, { 'x-goog-api-key': apiKey })
    } catch {
      this.emitError('Failed to open Gemini Live socket.')
      this.finish('error')
      return
    }
    this.socket = socket
    this.setupTimer = setTimeout(() => {
      this.emitError('Gemini Live did not finish setup in time.')
      this.finish('answer-timeout')
    }, this.deps.setupTimeoutMs)

    socket.on('open', () => {
      if (!this.ended) {
        this.sendJson(buildGeminiLiveSetupMessage({ agentLabel, voice: this.voice, history }))
      }
    })
    socket.on('message', (raw) => this.handleMessage(raw))
    socket.on('error', () => {
      if (!this.ended) {
        this.emitError('Gemini Live connection error.')
        this.finish('error')
      }
    })
    socket.on('close', (code) => {
      if (!this.ended) {
        this.finish(code === 1000 ? 'requested' : 'transport-closed')
      }
    })
  }

  feedInput(payload: GeminiLiveInputPayload): boolean {
    if (this.ended) {
      return false
    }
    if (payload.kind === 'cancel-delegation') {
      this.delegations.cancelAllActive()
      return true
    }
    if (!this.ready || !this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false
    }
    if (payload.kind === 'audio-stream-end') {
      this.sendJson(buildGeminiLiveAudioStreamEndMessage())
      return true
    }
    if (this.socket.bufferedAmount > MAX_SOCKET_BUFFERED_BYTES) {
      return false
    }
    this.sendJson(buildGeminiLiveAudioInputMessage(payload.pcmBase64))
    return true
  }

  stop(reason: AgentSessionVoiceEndReason = 'requested'): void {
    this.finish(reason)
  }

  private handleMessage(raw: RawData | string): void {
    if (this.ended) {
      return
    }
    let parsedJson: unknown
    try {
      parsedJson = decodeGeminiLiveRawMessage(raw)
    } catch {
      return
    }
    const message = parseGeminiLiveServerMessage(parsedJson)
    switch (message.kind) {
      case 'setup-complete':
        this.clearSetupTimer()
        if (!this.ready) {
          this.ready = true
          this.emit({ type: 'ready', voice: this.voice })
        }
        return
      case 'server-content':
        for (const pcmBase64 of message.audioChunks) {
          this.emit({ type: 'audio', pcmBase64, sampleRate: GEMINI_LIVE_OUTPUT_SAMPLE_RATE })
        }
        if (message.inputTranscription) {
          const { text, finished } = message.inputTranscription
          this.captions.append('user', text, finished)
        }
        if (message.outputTranscription) {
          const { text, finished } = message.outputTranscription
          this.captions.append('assistant', text, finished)
        }
        if (message.interrupted) {
          this.captions.finalize('assistant')
          this.emit({ type: 'interrupted' })
        }
        if (message.turnComplete) {
          this.captions.finalizeAll()
          this.emit({ type: 'turn-complete' })
        }
        return
      case 'tool-call':
        for (const call of message.functionCalls) {
          this.handleFunctionCall(call)
        }
        return
      case 'tool-call-cancellation':
        for (const id of message.ids) {
          this.delegations.cancel(id)
        }
        return
      case 'go-away':
        this.emitError('Gemini Live session reached its time limit.')
        this.finish('transport-closed')
        break
      case 'ignored':
        break
    }
  }

  private handleFunctionCall(call: GeminiLiveFunctionCall): void {
    if (call.name !== DELEGATE_TO_CHAT_AGENT_TOOL_NAME) {
      this.sendJson(
        buildGeminiLiveToolResponseMessage({
          id: call.id,
          name: call.name,
          response: {
            status: 'refused',
            error: `Unsupported tool "${call.name}". Only ${DELEGATE_TO_CHAT_AGENT_TOOL_NAME} is available.`
          }
        })
      )
      return
    }
    const instruction = typeof call.args.instruction === 'string' ? call.args.instruction : ''
    void this.delegations.run(call.id, instruction).then((outcome) => {
      if (outcome && !this.ended) {
        this.sendJson(
          buildGeminiLiveToolResponseMessage({
            id: call.id,
            name: call.name,
            response: outcome,
            scheduling: 'WHEN_IDLE'
          })
        )
      }
    })
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (this.ended || !this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return
    }
    try {
      this.socket.send(JSON.stringify(payload))
    } catch {
      this.finish('transport-closed')
    }
  }

  private emitError(message: string): void {
    if (!this.ended) {
      this.emit({ type: 'error', message })
    }
  }

  private refuse(reason: 'busy' | 'api-key-missing' | 'keychain-unavailable'): void {
    if (this.ended) {
      return
    }
    this.ended = true
    this.clearSetupTimer()
    this.delegations.dispose()
    this.onClosed()
    this.emit({ type: 'refused', reason })
  }

  private finish(reason: AgentSessionVoiceEndReason): void {
    if (this.ended) {
      return
    }
    this.ended = true
    this.clearSetupTimer()
    this.captions.finalizeAll()
    this.delegations.dispose()
    const socket = this.socket
    this.socket = null
    try {
      socket?.close(1000, 'ended')
    } catch {
      // Closing an already failed socket must not block terminal notification.
    }
    this.onClosed()
    this.emit({ type: 'ended', reason })
  }

  private clearSetupTimer(): void {
    if (this.setupTimer !== null) {
      clearTimeout(this.setupTimer)
      this.setupTimer = null
    }
  }
}
