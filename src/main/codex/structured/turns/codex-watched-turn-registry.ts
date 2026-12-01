import type { WatchedCodexTurnState } from './codex-silent-turn-steer-gate'

/** Stopped turns kept so late frames and a failed Stop can still find them. */
export const CODEX_STOPPED_TURN_TOMBSTONE_CAP = 64

/** Running silent-turn watches plus a bounded set of stopped ones awaiting turn/completed. */
export class CodexWatchedTurnRegistry {
  private readonly running = new Map<string, WatchedCodexTurnState>()
  private readonly stopped = new Map<string, WatchedCodexTurnState>()
  // Newest running entry, so frames without a turn ID never scan the map.
  private newest: WatchedCodexTurnState | undefined

  get latest(): WatchedCodexTurnState | undefined {
    return this.newest
  }

  get(turnId: string): WatchedCodexTurnState | undefined {
    return this.running.get(turnId)
  }

  getRunningOrStopped(turnId: string): WatchedCodexTurnState | undefined {
    return this.running.get(turnId) ?? this.stopped.get(turnId)
  }

  isStopped(turnId: string): boolean {
    return this.stopped.has(turnId)
  }

  values(): IterableIterator<WatchedCodexTurnState> {
    return this.running.values()
  }

  some(predicate: (state: WatchedCodexTurnState) => boolean): boolean {
    for (const state of this.running.values()) {
      if (predicate(state)) {
        return true
      }
    }
    return false
  }

  track(state: WatchedCodexTurnState): void {
    this.running.set(state.turnId, state)
    this.newest = state
  }

  untrack(state: WatchedCodexTurnState): void {
    this.running.delete(state.turnId)
    if (this.newest === state) {
      this.newest = undefined
      for (const remaining of this.running.values()) {
        this.newest = remaining
      }
    }
  }

  /** Retires a stopped turn from the running set; the oldest tombstone past the cap is dropped. */
  tombstone(state: WatchedCodexTurnState): void {
    this.untrack(state)
    this.stopped.delete(state.turnId)
    this.stopped.set(state.turnId, state)
    if (this.stopped.size > CODEX_STOPPED_TURN_TOMBSTONE_CAP) {
      const oldest = this.stopped.keys().next().value
      if (oldest !== undefined) {
        this.stopped.delete(oldest)
      }
    }
  }

  takeStopped(turnId: string): WatchedCodexTurnState | undefined {
    const state = this.stopped.get(turnId)
    this.stopped.delete(turnId)
    return state
  }

  counts(): { running: number; stopped: number } {
    return { running: this.running.size, stopped: this.stopped.size }
  }

  clear(): void {
    this.running.clear()
    this.stopped.clear()
    this.newest = undefined
  }
}
