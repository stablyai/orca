import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import type { StoreRuntimeState } from '../store-runtime-state'

export type AutomationRunMutation = {
  kind: 'append' | 'update'
  before: readonly AutomationRun[]
  run: AutomationRun
}

/** One automation run by id, as stored: no history is copied or sorted to find it. */
export class AutomationRunLookup {
  private indexedRuns: readonly AutomationRun[] | null = null
  private readonly byId = new Map<string, AutomationRun>()

  constructor(private readonly runtime: Pick<StoreRuntimeState, 'state'>) {}

  invalidate(): void {
    this.indexedRuns = null
    this.byId.clear()
  }

  recordMutation(mutation?: AutomationRunMutation): void {
    const nextRuns = this.runtime.state.automationRuns
    if (mutation && mutation.before === this.indexedRuns) {
      const { before, run } = mutation
      if (
        mutation.kind === 'update' &&
        nextRuns.length === before.length &&
        this.byId.has(run.id)
      ) {
        // Both update and fold replace every match for this ID.
        this.byId.set(run.id, run)
        this.indexedRuns = nextRuns
        return
      }
      if (
        mutation.kind === 'append' &&
        nextRuns.length === before.length + 1 &&
        nextRuns.at(-1) === run
      ) {
        if (!this.byId.has(run.id)) {
          this.byId.set(run.id, run)
        }
        this.indexedRuns = nextRuns
        return
      }
    }
    this.invalidate()
  }

  getAutomationRun(runId: string): AutomationRun | null {
    const runs = this.runtime.state.automationRuns
    if (runs !== this.indexedRuns) {
      this.invalidate()
      for (const run of runs) {
        if (!this.byId.has(run.id)) {
          this.byId.set(run.id, run)
        }
      }
      this.indexedRuns = runs
    }
    return this.byId.get(runId) ?? null
  }
}
