import {
  boundPayload,
  digestPayload
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'

/** Codex persists the initial user message first, giving restored submissions ordinal 0. */
export const CODEX_USER_MESSAGE_ORDINAL = 0

export const MAX_CODEX_TURN_ORDINAL_ENTRIES = 256
export const MAX_CODEX_TURN_ORDINAL_BYTES = 512 * 1024

type MessagePosition = {
  ordinal: number
  source: 'seeded' | 'replayed' | 'live' | 'resumed' | 'relay'
}

/** Assigns stable message ordinals while retaining a bounded late-frame window. */
export class CodexTurnOrdinals {
  private readonly turns = new Map<
    string,
    {
      assigned: Map<string, MessagePosition>
      reassigned?: Set<number>
      pendingReply?: number
      next: number
      active: boolean
    }
  >()
  private retainedBytes = 0
  private evictedNext = 0
  private readonly forgottenTurns = new Set<string>()
  private readonly retiredReassignments = new Set<string>()

  get forgottenTurnCount(): number {
    return this.forgottenTurns.size
  }

  get bytes(): number {
    return this.retainedBytes
  }

  private keyPart(value: string): string {
    const encoded = encodeURIComponent(value)
    if (Buffer.byteLength(encoded, 'utf8') <= 256) {
      return encoded
    }
    const suffix = `#${digestPayload(value).slice(0, 24)}`
    return `${
      boundPayload(encoded, {
        inlineHeadBytes: 256 - Buffer.byteLength(suffix, 'utf8')
      }).head
    }${suffix}`
  }

  private turnKey(threadId: string, turnId: string): string {
    return `${this.keyPart(threadId)}:${this.keyPart(turnId)}`
  }

  private evictTurn(key: string): void {
    const turn = this.turns.get(key)
    if (!turn) {
      return
    }
    this.evictedNext = Math.max(this.evictedNext, turn.next)
    this.turns.delete(key)
    this.forgottenTurns.delete(key)
    this.retiredReassignments.delete(key)
    this.retainedBytes -= Buffer.byteLength(key, 'utf8')
    for (const item of turn.assigned.keys()) {
      this.retainedBytes -= Buffer.byteLength(item, 'utf8')
    }
  }

  private trimForgotten(): void {
    while (this.forgottenTurnCount > MAX_CODEX_TURN_ORDINAL_ENTRIES) {
      let oldest = this.forgottenTurns.values().next().value
      if (!oldest) {
        break
      }
      this.forgottenTurns.delete(oldest)
      // Reassigned positions outlive ordinary turns so a late original cannot reclaim them.
      if (this.turns.get(oldest)?.assigned.size) {
        this.retiredReassignments.add(oldest)
        if (this.retiredReassignments.size <= MAX_CODEX_TURN_ORDINAL_ENTRIES) {
          continue
        }
        oldest = this.retiredReassignments.values().next().value
        if (!oldest) {
          break
        }
      }
      this.evictTurn(oldest)
    }
  }

  private trimBytes(currentTurnKey: string): void {
    this.trimForgotten()
    while (this.retainedBytes > MAX_CODEX_TURN_ORDINAL_BYTES) {
      const forgotten =
        this.retiredReassignments.values().next().value ?? this.forgottenTurns.values().next().value
      const oldest = forgotten ?? this.turns.keys().next().value
      if (typeof oldest !== 'string') {
        break
      }
      const turn = this.turns.get(oldest)
      if (oldest === currentTurnKey && this.turns.size === 1 && turn) {
        const itemKey = turn.assigned.keys().next().value
        if (typeof itemKey !== 'string') {
          break
        }
        const ordinal = turn.assigned.get(itemKey)?.ordinal
        turn.assigned.delete(itemKey)
        if (ordinal !== undefined) {
          turn.reassigned?.delete(ordinal)
        }
        this.retainedBytes = Math.max(
          Buffer.byteLength(currentTurnKey, 'utf8'),
          this.retainedBytes - Buffer.byteLength(itemKey, 'utf8')
        )
        continue
      }
      if (!turn) {
        break
      }
      this.evictTurn(oldest)
    }
  }

  hasItems(threadId: string, turnId: string): boolean {
    return this.turns.has(this.turnKey(threadId, turnId))
  }

  position(
    threadId: string,
    turnId: string,
    itemId: string
  ): Readonly<MessagePosition> | undefined {
    return this.turns.get(this.turnKey(threadId, turnId))?.assigned.get(this.keyPart(itemId))
  }

  /** A completion for an unknown, inactive turn cannot safely restart at ordinal zero. */
  prepareLateCompletion(threadId: string, turnId: string): void {
    if (this.evictedNext > 0 && !this.hasItems(threadId, turnId)) {
      const key = this.turnKey(threadId, turnId)
      this.turns.set(key, { assigned: new Map(), next: this.evictedNext, active: true })
      this.retainedBytes += Buffer.byteLength(key, 'utf8')
      this.trimBytes(key)
    }
  }

  seed(threadId: string, turnId: string, ids: readonly string[], pendingReply?: number): void {
    for (const id of ids) {
      this.ordinalFor(threadId, turnId, id, 'seeded')
    }
    if (pendingReply === undefined) {
      return
    }
    const turn = this.turns.get(this.turnKey(threadId, turnId))
    if (!turn || turn.pendingReply !== undefined) {
      return
    }
    for (const position of turn.assigned.values()) {
      if (position.ordinal >= pendingReply) {
        position.ordinal++
      }
    }
    turn.next++
    turn.pendingReply = pendingReply
  }

  ordinalFor(
    threadId: string,
    turnId: string,
    codexItemId: string,
    source: 'live' | 'seeded' | 'reply' | 'relay' = 'live'
  ): number {
    const turnKey = this.turnKey(threadId, turnId)
    let turn = this.turns.get(turnKey)
    if (!turn) {
      turn = { assigned: new Map(), next: 0, active: true }
      this.turns.set(turnKey, turn)
      this.retainedBytes += Buffer.byteLength(turnKey, 'utf8')
    } else {
      if (!turn.active) {
        this.turns.delete(turnKey)
        this.turns.set(turnKey, turn)
      }
      turn.active = true
      this.forgottenTurns.delete(turnKey)
      this.retiredReassignments.delete(turnKey)
    }
    const itemKey = this.keyPart(codexItemId)
    const existing = turn.assigned.get(itemKey)
    if (existing !== undefined) {
      if (source !== 'seeded' && existing.source === 'seeded') {
        existing.source = 'replayed'
      } else if (source === 'reply' && existing.source === 'relay') {
        existing.source = 'resumed'
      }
      return existing.ordinal
    }
    const pending = source === 'reply' || source === 'relay' ? turn.pendingReply : undefined
    const ordinal = pending ?? turn.next++
    if (pending !== undefined) {
      delete turn.pendingReply
    }
    turn.assigned.set(itemKey, {
      ordinal,
      source: source === 'reply' ? (pending !== undefined ? 'resumed' : 'live') : source
    })
    this.retainedBytes += Buffer.byteLength(itemKey, 'utf8')
    this.trimBytes(turnKey)
    return ordinal
  }

  /** A replacement id takes the same position, even if an async message has since followed it. */
  release(threadId: string, turnId: string, codexItemId: string, replacementId?: string): void {
    const turnKey = this.turnKey(threadId, turnId)
    const turn = this.turns.get(turnKey)
    if (!turn || !turn.active) {
      return
    }
    const itemKey = this.keyPart(codexItemId)
    const position = turn.assigned.get(itemKey)
    if (!position) {
      return
    }
    const { ordinal } = position
    turn.assigned.delete(itemKey)
    this.retainedBytes = Math.max(0, this.retainedBytes - Buffer.byteLength(itemKey, 'utf8'))
    if (replacementId === undefined && ordinal !== turn.next - 1) {
      if (position.source === 'resumed' || position.source === 'relay') {
        turn.pendingReply = ordinal
      }
      turn.reassigned?.delete(ordinal)
      return
    }
    // Both a changed completion id and a new retry can take the released position.
    turn.reassigned ??= new Set()
    turn.reassigned.add(ordinal)
    if (replacementId !== undefined) {
      const replacement = this.keyPart(replacementId)
      turn.assigned.set(replacement, { ordinal, source: 'live' })
      this.retainedBytes += Buffer.byteLength(replacement, 'utf8')
      this.trimBytes(turnKey)
    } else {
      turn.next = ordinal
    }
  }

  forgetTurn(threadId: string, turnId: string): void {
    const turnKey = this.turnKey(threadId, turnId)
    const turn = this.turns.get(turnKey)
    if (turn) {
      for (const [key, { ordinal }] of turn.assigned) {
        if (!turn.reassigned?.has(ordinal)) {
          turn.assigned.delete(key)
          this.retainedBytes -= Buffer.byteLength(key, 'utf8')
        }
      }
      turn.active = false
      delete turn.pendingReply
      this.retiredReassignments.delete(turnKey)
      this.forgottenTurns.delete(turnKey)
      this.forgottenTurns.add(turnKey)
      this.turns.delete(turnKey)
      this.turns.set(turnKey, turn)
      this.trimForgotten()
    }
  }
}
