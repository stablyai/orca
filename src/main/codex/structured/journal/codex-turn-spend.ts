import type { AgentJournalTurnLifecycle } from '../../../../shared/agent-session/journal/agent-journal-turn-lifecycle'
import { readRecord } from '../../app-server/codex-item-field-readers'

/** One primary Codex thread. Its cumulative counter includes every request, even across compaction. */
export class CodexTurnSpend {
  private previous: number | undefined = 0
  private active?: { id: string; total?: number; incomplete: boolean }
  private readonly interrupted = new Map<string, number | undefined>()

  observe(id: string, params: unknown): void {
    if (this.active?.id !== id) {
      if (this.active) {
        this.interrupted.set(this.active.id, this.active.total)
        this.previous = undefined
      }
      this.active = {
        id,
        incomplete: this.previous === undefined || this.interrupted.has(id)
      }
    }
    const current = this.active
    const usage = readRecord(readRecord(params).tokenUsage)
    const total = readRecord(usage.total).totalTokens
    const last = readRecord(usage.last).totalTokens
    if (typeof total !== 'number' || !Number.isSafeInteger(total) || total <= 0) {
      current.incomplete = true
      current.total = undefined
      return
    }
    const previous = current.total ?? this.previous
    if (previous === undefined) {
      current.incomplete = true
      current.total = total
      return
    }
    // Replay and compaction can restate unchanged spend with a different context size.
    if (total === previous) {
      return
    }
    if (total < previous || total - previous !== last) {
      current.incomplete = true
    }
    current.total = total
  }

  read(id: string): AgentJournalTurnLifecycle['tokenUsage'] {
    const current = this.active
    if (current?.id !== id) {
      // A later report on another turn cannot establish this turn's delta, but its
      // arrival does not invalidate the last session total observed for this turn.
      const session = this.interrupted.get(id)
      return session === undefined ? undefined : { session }
    }
    if (current.total === undefined) {
      return undefined
    }
    const session = current.total
    return current.incomplete || this.previous === undefined
      ? { session }
      : { session, turn: session - this.previous }
  }

  settle(id: string): void {
    this.interrupted.delete(id)
    if (!this.active || this.active.id === id) {
      // A turn with no report breaks the chain of known starting counts.
      this.previous = this.active?.total
      this.active = undefined
    }
  }

  clear(): void {
    this.active = undefined
    this.previous = 0
    this.interrupted.clear()
  }
}
