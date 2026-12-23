import { randomUUID } from 'node:crypto'
import {
  VOICE_CALL_MAX_RECENT_CALLS,
  createVoiceCallRecord,
  isTerminalVoiceCallStatus,
  transitionVoiceCall,
  type VoiceCallAnswerResult,
  type VoiceCallDirection,
  type VoiceCallEndResult,
  type VoiceCallEvent,
  type VoiceCallListResult,
  type VoiceCallRecord,
  type VoiceCallStartResult,
  type VoiceCallTarget,
  type VoiceCallTransitionAction
} from '../../shared/voice-call/voice-call-types'

export type VoiceCallStartInput = {
  from?: string
  title?: string
  message?: string
  direction?: VoiceCallDirection
  target?: VoiceCallTarget
  sessionId?: string
  worktreeId?: string
  botName?: string
}

type Clock = () => number

/**
 * In-memory voice call registry and state machine. A call is created ringing for inbound
 * calls and active for outbound calls; all state changes broadcast one event to listeners
 * (the desktop broadcaster forwards them to renderer windows).
 */
export class VoiceCallService {
  private readonly calls = new Map<string, VoiceCallRecord>()
  private readonly order: string[] = []
  private readonly listeners = new Set<(event: VoiceCallEvent) => void>()

  constructor(private readonly now: Clock = Date.now) {}

  subscribe(listener: (event: VoiceCallEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  start(input: VoiceCallStartInput): VoiceCallStartResult {
    const now = this.now()
    // One live call at a time in v1: starting another ends the previous conversation.
    for (const existing of this.calls.values()) {
      if (!isTerminalVoiceCallStatus(existing.status)) {
        const ended = transitionVoiceCall(existing, { kind: 'end', reason: 'replaced' }, now)
        if (ended) {
          this.store(ended)
          this.emit({ type: 'voiceCallEnded', call: ended })
        }
      }
    }
    const direction: VoiceCallDirection = input.direction ?? 'inbound'
    const target = resolveTarget(input)
    const from = input.from?.trim() || (direction === 'outbound' ? 'You' : 'Agent')
    const call = createVoiceCallRecord({
      callId: randomUUID(),
      direction,
      from,
      ...(input.title ? { title: input.title } : {}),
      ...(input.message ? { message: input.message } : {}),
      ...(target ? { target } : {}),
      now
    })
    this.store(call)
    this.emit({
      type: direction === 'inbound' ? 'voiceCallIncoming' : 'voiceCallUpdated',
      call
    })
    return { call }
  }

  answer(
    callId: string,
    action: 'accept' | 'decline',
    reason?: string
  ): VoiceCallAnswerResult {
    const current = this.calls.get(callId)
    if (!current) {
      return { call: null }
    }
    const transition: VoiceCallTransitionAction =
      action === 'accept'
        ? { kind: 'accept' }
        : { kind: 'decline', ...(reason ? { reason } : {}) }
    const next = transitionVoiceCall(current, transition, this.now())
    if (!next) {
      return { call: null }
    }
    this.store(next)
    this.emit({ type: action === 'accept' ? 'voiceCallUpdated' : 'voiceCallEnded', call: next })
    return { call: next }
  }

  end(callId: string, reason?: string): VoiceCallEndResult {
    const current = this.calls.get(callId)
    if (!current) {
      return { call: null }
    }
    const next = transitionVoiceCall(
      current,
      { kind: 'end', ...(reason ? { reason } : {}) },
      this.now()
    )
    if (!next) {
      return { call: null }
    }
    this.store(next)
    this.emit({ type: 'voiceCallEnded', call: next })
    return { call: next }
  }

  list(params: { callId?: string; includeEnded?: boolean } = {}): VoiceCallListResult {
    if (params.callId) {
      const call = this.calls.get(params.callId)
      return { calls: call ? [call] : [] }
    }
    const calls: VoiceCallRecord[] = []
    for (const callId of this.order) {
      const call = this.calls.get(callId)
      if (!call) {
        continue
      }
      if (params.includeEnded || !isTerminalVoiceCallStatus(call.status)) {
        calls.push(call)
      }
    }
    return { calls: calls.reverse() }
  }

  get(callId: string): VoiceCallRecord | null {
    return this.calls.get(callId) ?? null
  }

  private store(record: VoiceCallRecord): void {
    if (!this.calls.has(record.callId)) {
      this.order.push(record.callId)
    }
    this.calls.set(record.callId, record)
    // Keep every live call; trim only the oldest terminal records past the retention cap.
    while (this.order.length > VOICE_CALL_MAX_RECENT_CALLS) {
      const oldest = this.order[0]
      if (!oldest) {
        break
      }
      const stored = this.calls.get(oldest)
      if (stored && !isTerminalVoiceCallStatus(stored.status)) {
        break
      }
      this.order.shift()
      this.calls.delete(oldest)
    }
  }

  private emit(event: VoiceCallEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (error) {
        console.warn('[voice-call] event listener failed', error)
      }
    }
  }
}

function resolveTarget(input: VoiceCallStartInput): VoiceCallTarget | undefined {
  if (input.target) {
    return input.target
  }
  if (!input.sessionId) {
    return undefined
  }
  const botName = input.botName?.trim() || undefined
  return {
    kind: botName ? 'bot-chat' : 'session',
    sessionId: input.sessionId,
    ...(input.worktreeId ? { worktreeId: input.worktreeId } : {}),
    ...(botName ? { botName } : {}),
    label: botName || input.sessionId
  }
}

export const voiceCallService = new VoiceCallService()
