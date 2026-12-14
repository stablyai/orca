import type {
  AgentSessionVoiceEndReason,
  AgentSessionVoiceRefusal
} from '../../../../../shared/agent-session/agent-session-voice-conversation'
import type { LiveVoiceEngine } from '../../../../../shared/speech/speech-types'

export type NativeChatVoiceFailure =
  | 'microphone-denied'
  | 'microphone-unavailable'
  | 'microphone-lost'
  | 'connect-timeout'
  | 'connection-lost'
  | 'provider-error'
  | Exclude<AgentSessionVoiceEndReason, 'requested' | 'error'>
  | AgentSessionVoiceRefusal

export type NativeChatVoiceCaption = {
  id: string
  role: 'user' | 'assistant'
  text: string
}

export type NativeChatVoiceDelegationIndicator =
  | 'working'
  | 'awaiting-approval'
  | 'awaiting-answer'

export type NativeChatVoiceCallState = {
  engine?: LiveVoiceEngine
  /** `starting`: microphone and setup; `connecting`: waiting for host/provider handshake. */
  phase: 'starting' | 'connecting' | 'live' | 'ended'
  muted: boolean
  speaking: 'user' | 'assistant' | null
  captions: readonly NativeChatVoiceCaption[]
  /** The preferred voice this chat's Codex does not offer; its default voice speaks instead. */
  unavailableVoice: string | null
  /** Live non-blocking delegation indicator for Gemini Live calls. */
  delegationStatus?: NativeChatVoiceDelegationIndicator | null
  failure: { kind: NativeChatVoiceFailure; message?: string } | null
}

export type NativeChatVoiceCallHandle = {
  readonly current: NativeChatVoiceCallState
  start(): Promise<void>
  stop(): void
  setMuted(muted: boolean): void
}

export function classifyVoiceMicrophoneFailure(error: unknown): NativeChatVoiceFailure {
  const name = error instanceof Error ? error.name : ''
  return name === 'NotAllowedError' || name === 'SecurityError'
    ? 'microphone-denied'
    : 'microphone-unavailable'
}
