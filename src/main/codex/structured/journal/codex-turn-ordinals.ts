import {
  boundPayload,
  digestPayload
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'

/** Codex persists the initial user message first, giving restored submissions ordinal 0. */
export const CODEX_USER_MESSAGE_ORDINAL = 0

export const MAX_CODEX_TURN_ORDINAL_ENTRIES = 256
export const MAX_CODEX_TURN_ORDINAL_BYTES = 512 * 1024

/** Assigns stable message ordinals while retaining a bounded late-frame window. */
export class CodexTurnOrdinals {
  // Ordinary turns may age out while both ids of a transferred row can still arrive.
  private readonly replays = new Map<
    string,
    { stream: string; completed: string; ordinal: number; late: number; bytes: number }
  >()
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
    const key = this.turnKey(threadId, turnId)
    return this.turns.has(key) || this.replays.has(key)
  }

  /** Reserve a distinct ordinal for an independent late completion without creating a row. */
  confirmReplay(
    threadId: string,
    turnId: string,
    streamId: string,
    completedId: string,
    ordinal: number
  ): void {
    const key = this.turnKey(threadId, turnId)
    const stream = this.keyPart(streamId)
    const completed = this.keyPart(completedId)
    const turn = this.turns.get(key)
    const late = Math.max(turn?.next ?? 0, ordinal + 1)
    if (turn) {
      turn.next = late + 1
    }
    const bytes = Buffer.byteLength(key + stream + completed, 'utf8')
    this.retainedBytes += bytes - (this.replays.get(key)?.bytes ?? 0)
    this.replays.set(key, { stream, completed, ordinal, late, bytes })
    if (this.replays.size > MAX_CODEX_TURN_ORDINAL_ENTRIES) {
      const oldest = this.replays.entries().next().value
      if (oldest) {
        this.retainedBytes -= oldest[1].bytes
        this.replays.delete(oldest[0])
      }
    }
    this.trimBytes(key)
  }

  ordinalFor(threadId: string, turnId: string, codexItemId: string): number {
    const turnKey = this.turnKey(threadId, turnId)
    const itemKey = this.keyPart(codexItemId)
    const replay = this.replays.get(turnKey)
    if (replay?.completed === itemKey) {
      return replay.ordinal
    }
    if (replay?.stream === itemKey) {
      return replay.late
    }
    let turn = this.turns.get(turnKey)
    if (!turn) {
      turn = { assigned: new Map(), next: replay ? replay.late + 1 : 0, active: true }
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
