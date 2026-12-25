import {
  boundPayload,
  digestPayload
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'

/** Codex persists the initial user message first, giving restored submissions ordinal 0. */
export const CODEX_USER_MESSAGE_ORDINAL = 0

export const MAX_CODEX_TURN_ORDINAL_ENTRIES = 256
export const MAX_CODEX_TURN_ORDINAL_BYTES = 512 * 1024

export type RestoredCodexOrder = {
  next: number
  slots: readonly number[]
}

/** Assigns stable message ordinals while retaining a bounded late-frame window. */
export class CodexTurnOrdinals {
  private readonly turns = new Map<
    string,
    { assigned: Map<string, number>; next: number; active: boolean }
  >()
  private retainedBytes = 0
  private readonly forgottenTurns = new Set<string>()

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

  private trimForgotten(): void {
    while (this.forgottenTurnCount > MAX_CODEX_TURN_ORDINAL_ENTRIES) {
      const oldest = this.forgottenTurns.values().next().value
      if (!oldest) {
        break
      }
      const removed = this.turns.get(oldest)
      this.turns.delete(oldest)
      this.forgottenTurns.delete(oldest)
      if (removed) {
        this.retainedBytes = Math.max(
          0,
          this.retainedBytes -
            Buffer.byteLength(oldest, 'utf8') -
            [...removed.assigned.keys()].reduce((n, key) => n + Buffer.byteLength(key, 'utf8'), 0)
        )
      }
    }
  }

  private trimBytes(currentTurnKey: string): void {
    this.trimForgotten()
    while (this.retainedBytes > MAX_CODEX_TURN_ORDINAL_BYTES) {
      const forgotten = this.forgottenTurns.values().next().value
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
        turn.assigned.delete(itemKey)
        this.retainedBytes = Math.max(
          Buffer.byteLength(currentTurnKey, 'utf8'),
          this.retainedBytes - Buffer.byteLength(itemKey, 'utf8')
        )
        continue
      }
      if (!turn) {
        break
      }
      this.turns.delete(oldest)
      this.forgottenTurns.delete(oldest)
      this.retainedBytes = Math.max(
        0,
        this.retainedBytes -
          Buffer.byteLength(oldest, 'utf8') -
          [...turn.assigned.keys()].reduce((n, key) => n + Buffer.byteLength(key, 'utf8'), 0)
      )
    }
  }

  hasItems(threadId: string, turnId: string): boolean {
    return this.turns.has(this.turnKey(threadId, turnId))
  }

  private active(turnKey: string) {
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
    }
    return turn
  }

  seed(threadId: string, turnId: string, ids: readonly string[], restored?: RestoredCodexOrder) {
    if (!restored) {
      ids.forEach((id) => this.ordinalFor(threadId, turnId, id))
      return
    }
    const key = this.turnKey(threadId, turnId)
    const turn = this.active(key)
    turn.next = Math.max(turn.next, restored.next)
    for (const [index, slot] of restored.slots.entries()) {
      const id = ids[index]
      if (id !== undefined) {
        const item = this.keyPart(id)
        if (!turn.assigned.has(item)) {
          this.retainedBytes += Buffer.byteLength(item)
        }
        turn.assigned.set(item, slot)
      }
    }
    this.trimBytes(key)
  }

  ordinalFor(threadId: string, turnId: string, codexItemId: string): number {
    const turnKey = this.turnKey(threadId, turnId)
    const turn = this.active(turnKey)
    const itemKey = this.keyPart(codexItemId)
    const existing = turn.assigned.get(itemKey)
    if (existing !== undefined) {
      return existing
    }
    const ordinal = turn.next
    turn.assigned.set(itemKey, ordinal)
    this.retainedBytes += Buffer.byteLength(itemKey, 'utf8')
    turn.next += 1
    this.trimBytes(turnKey)
    return ordinal
  }

  release(threadId: string, turnId: string, codexItemId: string): void {
    const turn = this.turns.get(this.turnKey(threadId, turnId))
    if (!turn || !turn.active) {
      return
    }
    const itemKey = this.keyPart(codexItemId)
    const ordinal = turn.assigned.get(itemKey)
    if (ordinal === undefined) {
      return
    }
    turn.assigned.delete(itemKey)
    this.retainedBytes = Math.max(0, this.retainedBytes - Buffer.byteLength(itemKey, 'utf8'))
    if (ordinal === turn.next - 1) {
      turn.next = ordinal
    }
  }

  forgetTurn(threadId: string, turnId: string): void {
    const turnKey = this.turnKey(threadId, turnId)
    const turn = this.turns.get(turnKey)
    if (turn) {
      const assignedBytes = [...turn.assigned.keys()].reduce(
        (n, key) => n + Buffer.byteLength(key, 'utf8'),
        0
      )
      turn.assigned = new Map()
      turn.active = false
      this.forgottenTurns.delete(turnKey)
      this.forgottenTurns.add(turnKey)
      this.retainedBytes = Math.max(0, this.retainedBytes - assignedBytes)
      this.turns.delete(turnKey)
      this.turns.set(turnKey, turn)
      this.trimForgotten()
    }
  }
}
