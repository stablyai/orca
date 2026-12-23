import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import { readCodexVoiceInitialItems } from './codex-realtime-voice-context'
import { CodexVoiceSpokenHistory } from './codex-realtime-voice-spoken-history'
import { listV3Voices, offeredVoice } from './codex-realtime-voices'
import { codexRealtimeStartParams } from './codex-realtime-voice-start-params'
import {
  hearTranscriptWhileStopping,
  observeTranscriptCaption,
  type VoiceCaption
} from './codex-realtime-voice-captions'
import { speakTypedReply, type TypedReplySlot } from './codex-realtime-voice-typed-replies'
import type {
  AgentSessionVoiceEndReason,
  AgentSessionVoiceEvent
} from '../../../../shared/agent-session/agent-session-voice-conversation'

const ANSWER_TIMEOUT_MS = 30_000
const REQUEST_TIMEOUT_MS = 15_000

export type CodexRealtimeVoiceHandle = { stop: () => void }

type Slot = TypedReplySlot & {
  phase: 'starting' | 'active' | 'stopping'
  /** Cleared once the client is told the attempt ended; nothing reaches it afterwards. */
  emit: ((event: AgentSessionVoiceEvent) => void) | null
  answerTimer: ReturnType<typeof setTimeout> | null
  captions: Map<string, VoiceCaption>
  /** Codex refused our stop, so no requested close is coming; the next start asks again. */
  stopFailed: boolean
  /** Whether thread/realtime/start was sent; an unsent attempt has nothing for Codex to close. */
  startSent: boolean
  /** A rewind undid what this call heard, so speech finalized while it stops is not kept. */
  discardHeard: boolean
}

/**
 * One voice attempt per session and app-server connection. Codex's sdp/error/closed frames carry
 * only threadId, so attempts are fenced by order: every attempt whose start was sent ends with our
 * own `thread/realtime/stop`, whose `closed {reason: "requested"}` follows everything the core
 * emitted for that attempt. The slot stays occupied, refusing new starts, until that frame arrives
 * or the connection is gone. An attempt that ends before its start was sent has nothing to close
 * and frees its slot at once.
 */
export class CodexRealtimeVoice {
  private readonly slots = new Map<string, Slot>()
  private readonly spoken = new CodexVoiceSpokenHistory()

  /** Live voice keeps its child from the idle sweep; one whose stop failed may be retired. */
  confirmIdle(sessionId: string): Promise<'busy'> | undefined {
    return this.slots.get(sessionId)?.stopFailed === false ? Promise.resolve('busy') : undefined
  }

  /** Adapter deps whose child-ended events also end that child's voice session. */
  endWithChildren(
    deps: CodexStructuredSessionAdapterDeps,
    liveConnection: (sessionId: string) => CodexAppServerConnection | undefined
  ): CodexStructuredSessionAdapterDeps {
    return {
      ...deps,
      onEvent: (event) => {
        if (event.type === 'ended') {
          this.releaseEnded(event.sessionId, liveConnection(event.sessionId))
        }
        deps.onEvent?.(event)
      }
    }
  }

  /** Rewind undoes turns in place: forget what was heard and end a call that heard it. */
  forget(sessionId: string, threadId: string | undefined): void {
    const slot = this.slots.get(sessionId)
    this.spoken.forget(threadId, slot?.threadId)
    if (slot) {
      slot.discardHeard = true
      this.finish(sessionId, slot, 'requested')
    }
  }

  /** The voices this child accepts for the v3 session `start` opens. */
  async listVoices(
    session: Pick<CodexSession, 'connection' | 'ended'> | undefined
  ): Promise<string[] | null> {
    if (!session || session.ended || session.connection.closed) {
      return null
    }
    return listV3Voices(session.connection).catch(() => null)
  }

  start(
    session: Pick<CodexSession, 'threadId' | 'connection' | 'ended'> | undefined,
    input: {
      sessionId: string
      offerSdp: string
      voice?: string
      emit: (event: AgentSessionVoiceEvent) => void
    }
  ): CodexRealtimeVoiceHandle {
    const { sessionId } = input
    this.releaseEnded(sessionId, session?.connection)
    if (!session || session.ended || session.connection.closed) {
      input.emit({ type: 'refused', reason: 'not-running' })
      return { stop: () => {} }
    }
    const held = this.slots.get(sessionId)
    if (held) {
      if (held.stopFailed) {
        this.requestStop(sessionId, held)
      }
      input.emit({ type: 'refused', reason: 'busy' })
      return { stop: () => {} }
    }
    const { connection } = session
    const slot: Slot = {
      threadId: session.threadId,
      connection,
      phase: 'starting',
      emit: input.emit,
      answerTimer: null,
      captions: new Map(),
      stopFailed: false,
      startSent: false,
      discardHeard: false
    }
    this.slots.set(sessionId, slot)
    slot.answerTimer = setTimeout(
      () => this.finish(sessionId, slot, 'answer-timeout'),
      ANSWER_TIMEOUT_MS
    )
    const pending = () => this.slots.get(sessionId) === slot && slot.phase === 'starting'
    void Promise.all([
      readCodexVoiceInitialItems(connection, session.threadId, this.spoken.of(session.threadId)),
      offeredVoice(connection, input.voice)
    ])
      .then(([initialItems, offered]) => {
        // A stop while the history was read already answered; Codex never hears of this attempt.
        if (!pending()) {
          return
        }
        const { voice } = offered
        if (offered.unavailable && input.voice) {
          deliver(slot, { type: 'voice-unavailable', voice: input.voice })
        }
        slot.startSent = true
        return connection.request(
          'thread/realtime/start',
          codexRealtimeStartParams({
            threadId: session.threadId,
            offerSdp: input.offerSdp,
            voice,
            initialItems
          }),
          { timeoutMs: REQUEST_TIMEOUT_MS }
        )
      })
      .catch((error: unknown) => {
        if (pending()) {
          deliver(slot, { type: 'error', message: errorMessage(error) })
          this.finish(sessionId, slot, 'error')
        }
      })
    return { stop: () => this.finish(sessionId, slot, 'requested') }
  }

  observe = (
    sessionId: string,
    connection: CodexAppServerConnection | null,
    method: string,
    params: unknown
  ): void => {
    const slot = this.slots.get(sessionId)
    const record = readRecord(params)
    if (
      !slot ||
      slot.connection !== connection ||
      readString(record, 'threadId') !== slot.threadId
    ) {
      return
    }
    if (method === 'item/completed') {
      if (slot.phase === 'active') {
        speakTypedReply(slot, record)
      }
      return
    }
    if (method === 'thread/realtime/closed') {
      if (slot.phase === 'stopping') {
        if (readString(record, 'reason') === 'requested') {
          this.slots.delete(sessionId)
        }
        return
      }
      this.finish(
        sessionId,
        slot,
        readString(record, 'reason') === 'error' ? 'error' : 'transport-closed'
      )
      return
    }
    if (slot.phase === 'stopping') {
      hearTranscriptWhileStopping(this.spoken, slot, method, record)
      return
    }
    if (method === 'thread/realtime/sdp') {
      const sdp = readString(record, 'sdp')
      if (slot.phase === 'starting' && sdp) {
        clearAnswerTimer(slot)
        slot.phase = 'active'
        deliver(slot, { type: 'answer', sdp })
      }
      return
    }
    if (method === 'thread/realtime/error') {
      deliver(slot, {
        type: 'error',
        message: readString(record, 'message') ?? 'Codex voice failed.'
      })
      this.finish(sessionId, slot, 'error')
      return
    }
    observeTranscriptCaption(this.spoken, slot, method, record, (event) => deliver(slot, event))
  }

  /** No later request can run on this connection, so its voice session can no longer end by frame. */
  connectionClosed = (sessionId: string, connection: CodexAppServerConnection | null): void => {
    const slot = this.slots.get(sessionId)
    if (!slot || slot.connection !== connection) {
      return
    }
    if (slot.phase === 'stopping') {
      this.slots.delete(sessionId)
      return
    }
    this.finish(sessionId, slot, 'transport-closed')
  }

  /** A child ended: its voice session went with it, but a newer child's attempt stays. */
  private releaseEnded(sessionId: string, live: CodexAppServerConnection | undefined): void {
    const slot = this.slots.get(sessionId)
    if (slot && (slot.connection.closed || slot.connection !== live)) {
      this.drop(sessionId)
    }
  }

  private drop(sessionId: string): void {
    const slot = this.slots.get(sessionId)
    if (!slot) {
      return
    }
    this.slots.delete(sessionId)
    clearAnswerTimer(slot)
    slot.phase = 'stopping'
    deliver(slot, { type: 'ended', reason: 'provider-exited' })
    slot.emit = null
  }

  private finish(sessionId: string, slot: Slot, reason: AgentSessionVoiceEndReason): void {
    if (this.slots.get(sessionId) !== slot || slot.phase === 'stopping') {
      return
    }
    clearAnswerTimer(slot)
    slot.phase = 'stopping'
    deliver(slot, { type: 'ended', reason })
    slot.emit = null
    if (slot.connection.closed || !slot.startSent) {
      this.slots.delete(sessionId)
      return
    }
    this.requestStop(sessionId, slot)
  }

  // Stop always answers with closed(requested), even when the core never started a session.
  private requestStop(sessionId: string, slot: Slot): void {
    slot.stopFailed = false
    slot.connection
      .request(
        'thread/realtime/stop',
        { threadId: slot.threadId },
        { timeoutMs: REQUEST_TIMEOUT_MS }
      )
      .catch(() => {
        if (this.slots.get(sessionId) !== slot) {
          return
        }
        if (slot.connection.closed) {
          this.slots.delete(sessionId)
        } else {
          slot.stopFailed = true
        }
      })
  }
}

/** A client that vanished must not keep the provider's session from being stopped. */
function deliver(slot: Slot, event: AgentSessionVoiceEvent): void {
  try {
    slot.emit?.(event)
  } catch {
    slot.emit = null
  }
}

function clearAnswerTimer(slot: Slot): void {
  if (slot.answerTimer !== null) {
    clearTimeout(slot.answerTimer)
    slot.answerTimer = null
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
