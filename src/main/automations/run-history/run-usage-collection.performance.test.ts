// Perf contract: recording a cancelled run's usage checked the run still existed by building and
// sorting a normalized copy of its automation's whole history on main (#52857).

import { expect, it } from 'vitest'
import type {
  AutomationRun,
  AutomationDispatchResult
} from '#shared/automations/history/automation-run'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import {
  updateAutomationRun,
  type AutomationRunOperations
} from '../../persistence/scheduling-automations/automation-run-operations'
import { writeAutomationRunUsage } from './run-usage-collection'
import { createAutomationRunWriter } from './run-writer'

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
  const work = { historyListings: 0, mutations: 0, flushes: 0, announcements: 0 }
  const operations: AutomationRunOperations = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run update reads and writes only these fields of the state.
    state: {
      automations: [],
      automationRuns: removedDuringCollection ? runs.slice(0, -1) : runs
    } as unknown as PersistedState,
    flush: () => {},
    recordAutomationRunsDelta: () => {
      work.mutations++
    },
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
  const writer = createAutomationRunWriter(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run update path calls only these store methods.
    {
      parts: {
        automations: {
          updateAutomationRun: (result: AutomationDispatchResult) =>
            updateAutomationRun(operations, result)
        }
      },
      automationChangeSelector: () => null,
      flushPendingOrThrowAsync: async () => {
        work.flushes++
      }
    } as unknown as Parameters<typeof createAutomationRunWriter>[0],
    () => {
      work.announcements++
    }
  )
  const written = await writeAutomationRunUsage({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the usage write calls only listAutomations on store.
    store: {
      listAutomations: () => [],
      listAutomationRuns: () => {
        work.historyListings++
        return runs
      }
    } as unknown as Parameters<typeof writeAutomationRunUsage>[0]['store'],
    runs: writer,
    run,
    turnEndedAt: retained,
    claudeUsage: null,
    codexUsage: null
  })
  if (removedDuringCollection) {
    expect(written).toBe(run)
  } else {
    expect(written.usage?.status).toBe('unavailable')
  }
  return work
}

it('checks a cancelled run still exists without listing its history, at 10,000 and 100,000 runs', async () => {
  for (const retained of [10_000, 100_000]) {
    expect(await usageWriteWork(retained, false)).toEqual({
      historyListings: 0,
      mutations: 1,
      flushes: 1,
      announcements: 1
    })
    expect(await usageWriteWork(retained, true)).toEqual({
      historyListings: 0,
      mutations: 0,
      flushes: 0,
      announcements: 0
    })
  }
})
