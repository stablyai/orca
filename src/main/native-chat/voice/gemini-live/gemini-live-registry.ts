// Registry of active host-side Gemini 4 Live calls, enforcing one call per chat session.

import WebSocket from 'ws'
import {
  GEMINI_LIVE_DEFAULT_VOICE,
  isGeminiLiveVoiceName,
  type AgentSessionGeminiLiveEvent,
  type GeminiLiveVoiceName
} from '../../../../shared/agent-session/gemini-live-voice'
import { readGeminiLiveApiKey } from '../../../speech/gemini-live-api-key-store'
import {
  ActiveGeminiLiveCall,
  type GeminiLiveHost,
  type GeminiLiveInputPayload,
  type GeminiLiveSessionDeps
} from './gemini-live-session'

const SETUP_TIMEOUT_MS = 15_000

export class GeminiLiveVoiceRegistry {
  private readonly active = new Map<string, ActiveGeminiLiveCall>()
  private readonly deps: Required<GeminiLiveSessionDeps>

  constructor(deps: GeminiLiveSessionDeps = {}) {
    this.deps = {
      readApiKey: deps.readApiKey ?? readGeminiLiveApiKey,
      createSocket: deps.createSocket ?? ((url, headers) => new WebSocket(url, { headers })),
      now: deps.now ?? Date.now,
      setupTimeoutMs: deps.setupTimeoutMs ?? SETUP_TIMEOUT_MS
    }
  }

  start(input: {
    host: GeminiLiveHost
    sessionId: string
    callId: string
    voice?: string
    emit: (event: AgentSessionGeminiLiveEvent) => void
  }): { stop: () => void } {
    if (this.active.has(input.sessionId)) {
      input.emit({ type: 'refused', reason: 'busy' })
      return { stop: () => {} }
    }
    const voice: GeminiLiveVoiceName = isGeminiLiveVoiceName(input.voice)
      ? input.voice
      : GEMINI_LIVE_DEFAULT_VOICE
    const call = new ActiveGeminiLiveCall(
      input.sessionId,
      input.callId,
      voice,
      input.host,
      this.deps,
      input.emit,
      () => {
        if (this.active.get(input.sessionId) === call) {
          this.active.delete(input.sessionId)
        }
      }
    )
    this.active.set(input.sessionId, call)
    void call.start()
    return { stop: () => call.stop('requested') }
  }

  feedInput(sessionId: string, callId: string, payload: GeminiLiveInputPayload): boolean {
    const call = this.active.get(sessionId)
    if (!call || call.callId !== callId) {
      return false
    }
    return call.feedInput(payload)
  }

  stopAll(): void {
    for (const call of [...this.active.values()]) {
      call.stop('requested')
    }
  }
}

export const defaultGeminiLiveVoiceRegistry = new GeminiLiveVoiceRegistry()
