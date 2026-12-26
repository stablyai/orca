import type { CodexKeptTurnState } from './codex-structured-journal-contracts'
import type { CodexJournalActiveTurns } from './codex-structured-journal-translation-turn-state'

type KeptTiming = Omit<CodexKeptTurnState, 'id' | 'running'>

/** A kept agent's turns as it reported them at reattach; the replay that follows only fills in content. */
export class CodexJournalKeptTurns {
  /** Seeded from a kept agent: a replayed start never reopens a turn the journal holds ended. */
  seeded = false
  /** Turns a kept agent had finished at reattach (`thread\0turn`): their replayed start is old news. */
  private readonly finished = new Set<string>()
  /** Kept turns' saved start and opener: their end, replayed or live, keeps them. */
  private readonly timings = new Map<string, KeptTiming>()

  seed(
    threadId: string,
    turns: readonly CodexKeptTurnState[],
    activeTurns: Pick<CodexJournalActiveTurns, 'has' | 'remember'>
  ): void {
    this.seeded = true
    for (const { id, running, startedAt, requestOrigin } of turns) {
      if (startedAt !== undefined || requestOrigin) {
        this.timings.set(`${threadId}\u0000${id}`, {
          ...(startedAt !== undefined ? { startedAt } : {}),
          ...(requestOrigin ? { requestOrigin } : {})
        })
      }
      if (!running) {
        this.finished.add(`${threadId}\u0000${id}`)
      } else if (!activeTurns.has(threadId, id)) {
        // Its start was likely acked before the restart; a replayed earlier turn's start is
        // remembered after it, so that turn's rows stay its own until its end.
        activeTurns.remember(threadId, id)
      }
    }
  }

  isFinished(threadId: string, turnId: string): boolean {
    return this.finished.has(`${threadId}\u0000${turnId}`)
  }

  /** A kept turn's saved start predates any replayed one (its receipt is this attach's). */
  timing(threadId: string, turnId: string): KeptTiming | undefined {
    return this.timings.get(`${threadId}\u0000${turnId}`)
  }

  clear(): void {
    this.seeded = false
    this.finished.clear()
    this.timings.clear()
  }
}
