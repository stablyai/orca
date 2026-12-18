// Automation migration persistence helper extracted cleanly from AutomationPersistence.

import type { Automation } from '../../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import type { WriteFlushBarrierOperations } from '../profile-writing/write-flush-barriers'
import type { StoreRuntimeState } from '../store-runtime-state'

export type AutomationBotMigrationRuntime = Pick<
  StoreRuntimeState,
  'automationListProjectionCache' | 'automationRunsChanges' | 'dirtyProfileStateDomains' | 'state'
>

/** Atomically appends migrated disabled automations and settled historical runs without overwriting existing rows. */
export function importMigratedBotAutomationsOperation(
  context: { runtime: AutomationBotMigrationRuntime; flushBarriers: WriteFlushBarrierOperations },
  automations: readonly Automation[],
  runs: readonly AutomationRun[],
  markDomains: (touchedAutomations: boolean) => void
): void {
  const { runtime, flushBarriers } = context
  if (automations.length === 0 && runs.length === 0) {
    return
  }
  const existingAutoIds = new Set(runtime.state.automations.map((entry) => entry.id))
  for (const automation of automations) {
    if (existingAutoIds.has(automation.id)) {
      throw new Error(
        `Destination automation "${automation.id}" collides with an existing automation.`
      )
    }
  }
  const existingRunsById = new Map(runtime.state.automationRuns.map((entry) => [entry.id, entry]))
  const appendedRuns: AutomationRun[] = []
  for (const run of runs) {
    const existing = existingRunsById.get(run.id)
    if (!existing) {
      existingRunsById.set(run.id, run)
      appendedRuns.push(run)
      continue
    }
    if (existing.automationId === run.automationId) {
      continue
    }
    let candidate = `${run.id}-m-1`
    let n = 2
    while (existingRunsById.has(candidate)) {
      candidate = `${run.id}-m-${n++}`
    }
    const remapped = { ...run, id: candidate }
    existingRunsById.set(candidate, remapped)
    appendedRuns.push(remapped)
  }
  if (automations.length > 0) {
    runtime.state.automations = [...runtime.state.automations, ...automations]
    runtime.automationListProjectionCache = null
  }
  if (appendedRuns.length > 0) {
    const prevRuns = runtime.state.automationRuns
    const nextRuns = [...prevRuns, ...appendedRuns]
    runtime.state.automationRuns = nextRuns
    runtime.automationRunsChanges.recordDeltaOrReplace(
      { appends: appendedRuns },
      prevRuns,
      nextRuns,
      runtime.dirtyProfileStateDomains
    )
  }
  markDomains(automations.length > 0)
  flushBarriers.flushTracked()
}
