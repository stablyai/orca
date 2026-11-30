// Perf contract: recording a cancelled run's usage checked the run still existed by building and
// sorting a normalized copy of its automation's whole history on main (#52857).

import { expect, it } from 'vitest'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { writeAutomationRunUsage } from './run-usage-collection'

function retainedRun(index: number): AutomationRun {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the usage write reads only these fields of a run.
  return {
    id: `run-${index}`,
    automationId: 'auto-1',
    status: 'dispatch_failed',
    workspaceId: 'ws-1',
    terminalSessionId: null,
    startedAt: index,
    error: 'Cancelled before Orca saw it finish.'
  } as AutomationRun
}

async function usageWriteWork(retained: number, removedDuringCollection: boolean) {
  const runs = Array.from({ length: retained }, (_, index) => retainedRun(index))
  const run = runs[retained - 1]
  const work = { historyListings: 0, updates: 0 }
  await writeAutomationRunUsage({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the usage write calls only these store methods.
    store: {
      listAutomations: () => [],
      listAutomationRuns: () => {
        work.historyListings++
        return runs
      },
      getAutomationRun: (runId: string) =>
        removedDuringCollection ? null : (runs.find((entry) => entry.id === runId) ?? null)
    } as unknown as Parameters<typeof writeAutomationRunUsage>[0]['store'],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the usage write calls only updateRun.
    runs: {
      updateRun: async () => {
        work.updates++
        return run
      }
    } as unknown as Parameters<typeof writeAutomationRunUsage>[0]['runs'],
    run,
    claudeUsage: null,
    codexUsage: null
  })
  return work
}

it('checks a cancelled run still exists without listing its history, at 10,000 and 100,000 runs', async () => {
  for (const retained of [10_000, 100_000]) {
    expect(await usageWriteWork(retained, false)).toEqual({ historyListings: 0, updates: 1 })
    expect(await usageWriteWork(retained, true)).toEqual({ historyListings: 0, updates: 0 })
  }
})
