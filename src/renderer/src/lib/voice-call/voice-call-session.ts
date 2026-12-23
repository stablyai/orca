import { useSyncExternalStore } from 'react'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type {
  VoiceCallEvent,
  VoiceCallRecord,
  VoiceCallTranscriptEntry
} from '../../../../shared/voice-call/voice-call-types'

export type VoiceCallPhase = 'idle' | 'incoming' | 'active'

export type VoiceCallSessionState = {
  call: VoiceCallRecord | null
  phase: VoiceCallPhase
  transcript: VoiceCallTranscriptEntry[]
}

const IDLE_STATE: VoiceCallSessionState = { call: null, phase: 'idle', transcript: [] }

let state: VoiceCallSessionState = IDLE_STATE
const listeners = new Set<() => void>()

function publish(next: VoiceCallSessionState): void {
  state = next
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useVoiceCallSession(): VoiceCallSessionState {
  return useSyncExternalStore(subscribe, () => state, () => state)
}

export function readVoiceCallSession(): VoiceCallSessionState {
  return state
}

export const voiceCallSessionActions = {
  openCall(call: VoiceCallRecord): void {
    const sameCall = state.call?.callId === call.callId
    publish({
      call,
      phase: call.status === 'ringing' ? 'incoming' : 'active',
      transcript: sameCall ? state.transcript : []
    })
  },

  applyEvent(event: VoiceCallEvent): void {
    const current = state.call
    if (event.type === 'voiceCallIncoming') {
      publish({ call: event.call, phase: 'incoming', transcript: [] })
      return
    }
    if (event.type === 'voiceCallUpdated') {
      if (event.call.status !== 'active') {
        return
      }
      const sameCall = current?.callId === event.call.callId
      publish({
        call: event.call,
        phase: 'active',
        transcript: sameCall ? state.transcript : []
      })
      return
    }
    if (!current || current.callId === event.call.callId) {
      publish(IDLE_STATE)
    }
  },

  endCall(): void {
    publish(IDLE_STATE)
  },

  appendTranscript(role: VoiceCallTranscriptEntry['role'], text: string): void {
    const trimmed = text.trim()
    if (!trimmed) {
      return
    }
    const entry: VoiceCallTranscriptEntry = {
      id: createNonSecureContextUuid(),
      role,
      text: trimmed,
      timestamp: Date.now()
    }
    publish({ ...state, transcript: [...state.transcript, entry] })
  }
}
