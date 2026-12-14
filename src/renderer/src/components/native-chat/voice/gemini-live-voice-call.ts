// Renderer-side Gemini 4 Live call controller sharing the unified NativeChatVoiceCallHandle shape.

import type { AgentSessionGeminiLiveEvent } from '../../../../../shared/agent-session/gemini-live-voice'
import {
  classifyVoiceMicrophoneFailure,
  type NativeChatVoiceCallHandle,
  type NativeChatVoiceCallState,
  type NativeChatVoiceCaption,
  type NativeChatVoiceDelegationIndicator
} from './native-chat-voice-call-types'
import {
  createGeminiLivePcmPlayer,
  startGeminiLivePcmCapture,
  type GeminiLivePcmCaptureHandle,
  type GeminiLivePcmPlayerHandle
} from './gemini-live-pcm-audio'

const CONNECT_DEADLINE_MS = 45_000
const MAX_CAPTIONS = 4

export type GeminiLiveVoiceCallDeps = {
  openMicrophone: () => Promise<MediaStream>
  subscribe: (
    onEvent: (event: AgentSessionGeminiLiveEvent) => void,
    onError: (error: unknown) => void,
    onClose: () => void
  ) => Promise<{ unsubscribe: () => void }>
  sendAudio: (pcmBase64: string) => Promise<void>
  sendAudioStreamEnd: () => Promise<void>
  startCapture?: typeof startGeminiLivePcmCapture
  createPlayer?: typeof createGeminiLivePcmPlayer
}

export class GeminiLiveVoiceCall implements NativeChatVoiceCallHandle {
  private state: NativeChatVoiceCallState = {
    engine: 'gemini-live',
    phase: 'starting',
    muted: false,
    speaking: null,
    captions: [],
    unavailableVoice: null,
    delegationStatus: null,
    failure: null
  }
  private ended = false
  private stream: MediaStream | null = null
  private capture: GeminiLivePcmCaptureHandle | null = null
  private player: GeminiLivePcmPlayerHandle | null = null
  private subscription: { unsubscribe: () => void } | null = null
  private pendingAudio = 0
  private connectTimer: ReturnType<typeof setTimeout> | null = null
  private providerMessage: string | undefined

  constructor(
    private readonly deps: GeminiLiveVoiceCallDeps,
    private readonly onChange: (state: NativeChatVoiceCallState) => void
  ) {}

  get current(): NativeChatVoiceCallState {
    return this.state
  }

  async start(): Promise<void> {
    let stream: MediaStream
    try {
      stream = await this.deps.openMicrophone()
    } catch (error) {
      this.end({ kind: classifyVoiceMicrophoneFailure(error) })
      return
    }
    if (this.ended) {
      stream.getTracks().forEach((track) => track.stop())
      return
    }
    this.stream = stream
    this.connectTimer = setTimeout(() => this.end({ kind: 'connect-timeout' }), CONNECT_DEADLINE_MS)
    this.update({ phase: 'connecting' })
    try {
      const subscription = await this.deps.subscribe(
        (event) => this.receive(event),
        () => this.end({ kind: 'connection-lost' }),
        () => this.end({ kind: 'connection-lost' })
      )
      if (this.ended) {
        subscription.unsubscribe()
        return
      }
      this.subscription = subscription
    } catch {
      this.end({ kind: 'connection-lost' })
    }
  }

  stop(): void {
    this.end(null)
  }

  setMuted(muted: boolean): void {
    if (this.ended || this.state.muted === muted) {
      return
    }
    this.update({ muted })
    if (muted && this.state.phase === 'live') {
      void this.deps.sendAudioStreamEnd().catch(() => undefined)
    }
  }

  private receive(event: AgentSessionGeminiLiveEvent): void {
    if (this.ended) {
      return
    }
    switch (event.type) {
      case 'ready':
        this.clearConnectTimer()
        void this.beginAudioPipeline()
        break
      case 'audio':
        try {
          this.player?.enqueue(event.pcmBase64)
        } catch {
          this.end({ kind: 'provider-error' })
        }
        break
      case 'interrupted':
        this.player?.interrupt()
        this.update({ speaking: null })
        break
      case 'turn-complete':
        break
      case 'transcript':
        this.caption({ id: event.itemId, role: event.role, text: event.text })
        break
      case 'delegation': {
        const next: NativeChatVoiceDelegationIndicator | null =
          event.status === 'started'
            ? 'working'
            : event.status === 'awaiting-approval'
              ? 'awaiting-approval'
              : event.status === 'awaiting-answer'
                ? 'awaiting-answer'
                : null
        this.update({ delegationStatus: next })
        break
      }
      case 'error':
        this.providerMessage = event.message
        break
      case 'ended':
        this.end(
          event.reason === 'requested'
            ? null
            : event.reason === 'error'
              ? { kind: 'provider-error', ...this.message() }
              : { kind: event.reason, ...this.message() }
        )
        break
      case 'refused':
        this.end({ kind: event.reason })
        break
    }
  }

  private async beginAudioPipeline(): Promise<void> {
    if (this.ended || !this.stream) {
      return
    }
    const createPlayer = this.deps.createPlayer ?? createGeminiLivePcmPlayer
    const startCapture = this.deps.startCapture ?? startGeminiLivePcmCapture
    this.player = createPlayer((playing) => {
      if (!this.ended) {
        this.update({ speaking: playing ? 'assistant' : null })
      }
    })
    try {
      const capture = await startCapture({
        stream: this.stream,
        onChunk: (pcmBase64) => {
          if (!this.ended && !this.state.muted) {
            // Each chunk represents 100 ms. Never accumulate stale speech behind a stalled relay.
            if (this.pendingAudio >= 10) {
              this.end({ kind: 'connection-lost' })
              return
            }
            this.pendingAudio += 1
            void this.deps
              .sendAudio(pcmBase64)
              .catch(() => this.end({ kind: 'connection-lost' }))
              .finally(() => {
                this.pendingAudio -= 1
              })
          }
        },
        onTrackEnded: () => this.end({ kind: 'microphone-lost' })
      })
      if (this.ended) {
        capture.stop()
        return
      }
      this.capture = capture
      this.update({ phase: 'live' })
    } catch {
      this.end({ kind: 'microphone-unavailable' })
    }
  }

  private caption(next: NativeChatVoiceCaption): void {
    const rest = this.state.captions.filter((caption) => caption.id !== next.id)
    this.update({ captions: [...rest, next].slice(-MAX_CAPTIONS) })
  }

  private message(): { message?: string } {
    return this.providerMessage ? { message: this.providerMessage } : {}
  }

  private end(failure: NativeChatVoiceCallState['failure']): void {
    if (this.ended) {
      return
    }
    this.ended = true
    this.clearConnectTimer()
    this.capture?.stop()
    this.capture = null
    for (const track of this.stream?.getTracks() ?? []) {
      track.stop()
    }
    this.stream = null
    this.player?.stop()
    this.player = null
    const subscription = this.subscription
    this.subscription = null
    try {
      subscription?.unsubscribe()
    } catch {
      // Host stream cleanup must not leave local state stuck.
    }
    this.update({ phase: 'ended', speaking: null, delegationStatus: null, failure })
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer)
      this.connectTimer = null
    }
  }

  private update(patch: Partial<NativeChatVoiceCallState>): void {
    this.state = { ...this.state, ...patch }
    this.onChange(this.state)
  }
}
