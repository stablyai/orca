import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import type { StoreRuntimeState } from '../store-runtime-state'

const automationRunLookupContext = Symbol('AutomationRunLookup')

/** One automation run by id, as stored: no history is copied or sorted to find it. */
export class AutomationRunLookup {
  readonly [automationRunLookupContext]: { runtime: Pick<StoreRuntimeState, 'state'> }

  constructor(runtime: Pick<StoreRuntimeState, 'state'>) {
    this[automationRunLookupContext] = { runtime }
  }

  getAutomationRun(runId: string): AutomationRun | null {
    const { state } = this[automationRunLookupContext].runtime
    return state.automationRuns.find((run) => run.id === runId) ?? null
  }
}
