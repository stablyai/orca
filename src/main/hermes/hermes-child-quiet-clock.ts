import type { HermesSubagentSnapshot } from '../foreign-sqlite-readers/hermes-subagents-result'
import { isTerminalHermesChildState } from './hermes-child-roster'

export class HermesChildQuietClock {
  /** Drives poll back-off; heartbeats leave it alone so they never restart fast polling. */
  unchangedSince: number | null = null
  /** Drives the stale cutoff. Shared by all children: queued ones have no heartbeat yet. */
  silentSince: number | null = null
  private newestActivityAt = 0

  reset(): void {
    this.unchangedSince = this.silentSince = null
  }

  observe(changed: boolean, children: readonly HermesSubagentSnapshot[], now: number): void {
    let heartbeat = false
    for (const child of children) {
      const activityAt = isTerminalHermesChildState(child.state) ? 0 : (child.lastActivityAt ?? 0)
      if (activityAt > this.newestActivityAt) {
        this.newestActivityAt = activityAt
        heartbeat = true
      }
    }
    if (changed) {
      this.reset()
      return
    }
    this.unchangedSince ??= now
    this.silentSince = heartbeat ? now : (this.silentSince ?? now)
  }

  /** Host sleep is not silence: a child needs up to ~90 s after wake to save a heartbeat. */
  discount(lateMs: number): void {
    const late = Math.max(0, lateMs)
    this.unchangedSince &&= this.unchangedSince + late
    this.silentSince &&= this.silentSince + late
  }
}
