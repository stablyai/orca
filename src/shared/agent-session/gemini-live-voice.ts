// Official Gemini Live API bidirectional session contract between renderer and host.
// Audio PCM streams across the host so the Gemini API key never leaves the host process.

import type {
  AgentSessionVoiceEndReason,
  AgentSessionVoiceRefusal
} from './agent-session-voice-conversation'

export const GEMINI_LIVE_MODEL = 'models/gemini-4-live' as const
export const GEMINI_LIVE_INPUT_SAMPLE_RATE = 16_000 as const
export const GEMINI_LIVE_OUTPUT_SAMPLE_RATE = 24_000 as const
/** Bounds a single uplink PCM chunk (~24 KiB raw, ~32 KiB base64 is ~750 ms at 16 kHz mono). */
export const GEMINI_LIVE_MAX_PCM_BASE64_LENGTH = 64 * 1024

export const GEMINI_LIVE_VOICES = [
  'Puck',
  'Charon',
  'Kore',
  'Fenrir',
  'Aoede',
  'Zephyr',
  'Leda',
  'Orus'
] as const
export type GeminiLiveVoiceName = (typeof GEMINI_LIVE_VOICES)[number]
export const GEMINI_LIVE_DEFAULT_VOICE: GeminiLiveVoiceName = 'Puck'

export function isGeminiLiveVoiceName(value: string | undefined): value is GeminiLiveVoiceName {
  return value !== undefined && (GEMINI_LIVE_VOICES as readonly string[]).includes(value)
}

export type AgentSessionGeminiLiveDelegationStatus =
  | 'started'
  | 'awaiting-approval'
  | 'awaiting-answer'
  | 'completed'
  | 'cancelled'
  | 'failed'

export type AgentSessionGeminiLiveEvent =
  | { type: 'ready'; voice: GeminiLiveVoiceName }
  | { type: 'audio'; pcmBase64: string; sampleRate: typeof GEMINI_LIVE_OUTPUT_SAMPLE_RATE }
  | { type: 'interrupted' }
  | { type: 'turn-complete' }
  | {
      type: 'transcript'
      itemId: string
      role: 'user' | 'assistant'
      text: string
      final: boolean
    }
  | {
      type: 'delegation'
      callId: string
      status: AgentSessionGeminiLiveDelegationStatus
      summary?: string
    }
  | { type: 'error'; message: string }
  | { type: 'ended'; reason: AgentSessionVoiceEndReason }
  | { type: 'refused'; reason: AgentSessionVoiceRefusal }
