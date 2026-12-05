import type { ProviderRelayAckFloor } from '../../provider-relay/relayed-provider-output'
import { acpSessionUpdateFields } from '../process/acp-session-update-fields'

const MAX_OPEN_ITEMS = 256

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const toolCallKey = (sessionId: string | undefined, toolCallId: string): string =>
  sessionId ? `${sessionId}\0${toolCallId}` : toolCallId

/** Multi-session ack floor holding daemon acks below unclaimed frames, open tool calls, and active turns. */
export class AcpSharedServerAckFloor implements ProviderRelayAckFloor {
  readonly keepsHeldReplay = true
  private readonly calls = new Map<string, { seq: number; session?: string }>()
  private readonly turns = new Map<string, { firstSeq: number | null; promptIds: Set<number> }>()
  private readonly unclaimed = new Map<string, number>()
  private overflowFloor: number | null = null
  private handoffFloor: number | null = null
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
    if (sessionUpdate === 'tool_call' && toolCallId) {
      const key = toolCallKey(sessionId, toolCallId)
      if (!this.calls.has(key)) {
        if (this.calls.size < MAX_OPEN_ITEMS) {
          this.calls.set(key, { seq, ...(sessionId ? { session: sessionId } : {}) })
        } else {
          this.noteOverflow(seq)
        }
      }
    }
  }

  floor(_through?: number, released = 0): number | null {
    let min: number | null = null
    const consider = (seq: number | null): void => {
      if (seq !== null && seq > released && (min === null || seq < min)) {
        min = seq
      }
    }
    consider(this.overflowFloor)
    consider(this.handoffFloor)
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
    return held === null ? this.lastSeq : Math.min(this.lastSeq, Math.max(0, held - 1))
  }

  /** Prevents any frame arriving after quit handoff begins from being acknowledged. */
  freezeForHandoff(): void {
    this.handoffFloor ??= this.lastSeq + 1
  }

  released(seq: number): void {
    if (this.overflowFloor !== null && this.overflowFloor <= seq) {
      this.overflowFloor = null
    }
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
        this.noteOverflow(firstSeq ?? this.lastSeq + 1)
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
    const sessionId =
      isRecord(params) && typeof params.sessionId === 'string' ? params.sessionId : undefined
    if (
      isRecord(update) &&
      (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
      (update.status === 'completed' || update.status === 'failed') &&
      typeof update.toolCallId === 'string' &&
      this.calls.delete(toolCallKey(sessionId, update.toolCallId))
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
      } else {
        this.noteOverflow(seq)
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

  private noteOverflow(seq: number | null): void {
    if (seq !== null && seq > 0) {
      this.overflowFloor = this.overflowFloor === null ? seq : Math.min(this.overflowFloor, seq)
    }
  }
}
