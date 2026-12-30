import type { PipelineDefinition } from '#shared/pipelines/pipeline-schema'
import type { PipelineRunRow } from './store/pipeline-store-protocol'

const MAX_TIMER_MS = 2_147_483_647

/** SQLite's datetime('now') is UTC without a zone. */
function storedTimeMs(value: string): number {
  return Date.parse(`${value.replace(' ', 'T')}Z`)
}

/** One timer per Run with a time limit. It stops the Run directly, since a wake can wait behind a
 *  running command; a limit beyond the longest timer only rechecks. */
export class PipelineRunDeadlines {
  private readonly timers = new Map<string, NodeJS.Timeout>()

  constructor(
    private readonly expire: (runId: string) => void,
    private readonly recheck: (runId: string) => void
  ) {}

  /** True once the Run is past its limit; until then its timer is armed. */
  passed(run: PipelineRunRow, definition: PipelineDefinition): boolean {
    const minutes = definition.limits?.maxDurationMin
    if (minutes === undefined) {
      return false
    }
    const remaining = storedTimeMs(run.created_at) + minutes * 60_000 - Date.now()
    if (remaining <= 0) {
      return true
    }
    if (!this.timers.has(run.run_id)) {
      const capped = remaining > MAX_TIMER_MS
      const timer = setTimeout(
        () => {
          this.timers.delete(run.run_id)
          ;(capped ? this.recheck : this.expire)(run.run_id)
        },
        Math.min(remaining, MAX_TIMER_MS)
      )
      timer.unref?.()
      this.timers.set(run.run_id, timer)
    }
    return false
  }

  clear(runId: string): void {
    clearTimeout(this.timers.get(runId))
    this.timers.delete(runId)
  }

  clearAll(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
  }
}
