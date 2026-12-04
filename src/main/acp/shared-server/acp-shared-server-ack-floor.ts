import type { ProviderRelayAckFloor } from '../../provider-relay/relayed-provider-output'
import { acpSessionUpdateFields } from '../process/acp-session-update-fields'

const MAX_OPEN_ITEMS = 256

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Multi-session ack floor holding daemon acks below unclaimed frames, open tool calls, and active turns. */
export class AcpSharedServerAckFloor implements ProviderRelayAckFloor {
  readonly keepsHeldReplay = true
  private readonly calls = new Map<string, { seq: number; session?: string }>()
  private readonly turns = new Map<string, { firstSeq: number | null; promptIds: Set<number> }>()
  private readonly unclaimed = new Map<string, number>()
  private wakeAck: (() => void) | null = null
  private lastSeq = 0

  get currentSeq(): number {
    return this.lastSeq
  }

  observe(seq: number, line: string): void {
    if (seq > this.lastSeq) {
      this.lastSeq = seq
    }
    const update = acpSessionUpdateFields(line)
    if (!update?.sessionUpdate) {
      return
    }
    const { sessionId, sessionUpdate, toolCallId } = update
    if (sessionId) {
      const turn = this.turns.get(sessionId)
      if (turn && turn.firstSeq === null && turn.promptIds.size > 0) {
        turn.firstSeq = seq
      }
    }
    if (
      sessionUpdate === 'tool_call' &&
      toolCallId &&
      !this.calls.has(toolCallId) &&
      this.calls.size < MAX_OPEN_ITEMS
    ) {
      this.calls.set(toolCallId, { seq, ...(sessionId ? { session: sessionId } : {}) })
    }
  }

  floor(_through?: number, released = 0): number | null {
    let min: number | null = null
    const consider = (seq: number | null): void => {
      if (seq !== null && seq > released && (min === null || seq < min)) {
        min = seq
      }
    }
    for (const seq of this.unclaimed.values()) {
      consider(seq)
    }
    for (const call of this.calls.values()) {
      consider(call.seq)
    }
    for (const turn of this.turns.values()) {
      if (turn.promptIds.size > 0) {
        consider(turn.firstSeq)
      }
    }
    return min
  }

  /** Highest seq guaranteed not held back by any open floor entry. */
  safeAckedSeq(): number {
    const held = this.floor()
    return held === null ? this.lastSeq : Math.max(0, held - 1)
  }

  released(seq: number): void {
    for (const [id, call] of this.calls) {
      if (call.seq <= seq) {
        this.calls.delete(id)
      }
    }
    for (const [sessionId, firstSeq] of this.unclaimed) {
      if (firstSeq <= seq) {
        this.unclaimed.delete(sessionId)
      }
    }
    for (const turn of this.turns.values()) {
      if (turn.firstSeq !== null && turn.firstSeq <= seq) {
        turn.firstSeq = null
      }
    }
  }

  wake(ack: () => void): void {
    this.wakeAck = ack
  }

  notePromptStart(
    providerSessionId: string,
    requestId: number,
    firstSeq: number | null = null
  ): void {
    let turn = this.turns.get(providerSessionId)
    if (!turn) {
      if (this.turns.size >= MAX_OPEN_ITEMS) {
        return
      }
      turn = { firstSeq, promptIds: new Set() }
      this.turns.set(providerSessionId, turn)
    } else if (turn.promptIds.size === 0) {
      turn.firstSeq = firstSeq
    }
    turn.promptIds.add(requestId)
  }

  notePromptEnd(providerSessionId: string, requestId: number): void {
    const turn = this.turns.get(providerSessionId)
    if (!turn) {
      return
    }
    turn.promptIds.delete(requestId)
    if (turn.promptIds.size === 0) {
      this.turns.delete(providerSessionId)
      for (const [id, call] of this.calls) {
        if (call.session === providerSessionId) {
          this.calls.delete(id)
        }
      }
      this.wakeAck?.()
    }
  }

  noteSessionUpdate(params: unknown): void {
    const update = isRecord(params) ? params.update : undefined
    if (
      isRecord(update) &&
      (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
      (update.status === 'completed' || update.status === 'failed') &&
      typeof update.toolCallId === 'string' &&
      this.calls.delete(update.toolCallId)
    ) {
      this.wakeAck?.()
    }
  }

  noteUnclaimedFrame(providerSessionId: string, seq: number | null): void {
    if (seq === null || seq <= 0) {
      return
    }
    const existing = this.unclaimed.get(providerSessionId)
    if (existing === undefined) {
      if (this.unclaimed.size < MAX_OPEN_ITEMS) {
        this.unclaimed.set(providerSessionId, seq)
      }
    } else if (seq < existing) {
      this.unclaimed.set(providerSessionId, seq)
    }
  }

  clearUnclaimedSession(providerSessionId: string): void {
    if (this.unclaimed.delete(providerSessionId)) {
      this.wakeAck?.()
    }
  }
}
