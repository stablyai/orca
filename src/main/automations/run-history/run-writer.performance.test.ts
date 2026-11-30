// Perf contract: a run result that arrives after the run was cancelled changes nothing, yet it saved the
// whole profile (every retained run serialized on main) and announced a change (#52857).

import { expect, it } from 'vitest'
import {
  AUTOMATION_RUN_CANCELLED_ERROR,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import {
  updateAutomationRun,
  type AutomationRunOperations
} from '../../persistence/scheduling-automations/automation-run-operations'
import { createAutomationRunWriter } from './run-writer'

function run(index: number): AutomationRun {
  return {
    id: `run-${index}`,
    automationId: `auto-${index % 100}`,
    title: `Run ${index}`,
    scheduledFor: index,
    status: index === 0 ? 'dispatched' : 'completed',
    trigger: 'manual',
    workspaceId: 'ws-1',
    sessionKind: 'chat',
    chatSessionId: `chat-${index}`,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: index,
    dispatchedAt: index,
    createdAt: index
  }
}

async function lateCompletionWork(retained: number) {
  const operations: AutomationRunOperations = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run update reads and writes only these two fields of the state.
    state: {
      automations: [],
      automationRuns: Array.from({ length: retained }, (_, index) => run(index))
    } as unknown as PersistedState,
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
  const work = { flushes: 0, announcements: 0 }
  const writer = createAutomationRunWriter(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run update path calls only these store methods.
    {
      updateAutomationRun: (result) => updateAutomationRun(operations, result),
      getAutomationRun: (runId) =>
        operations.state.automationRuns.find((entry) => entry.id === runId) ?? null,
      automationChangeSelector: () => null,
      flushPendingOrThrowAsync: async () => {
        work.flushes++
      }
    } as unknown as Parameters<typeof createAutomationRunWriter>[0],
    () => {
      work.announcements++
    }
  )
  await writer.updateRun({
    runId: 'run-0',
    status: 'dispatch_failed',
    error: AUTOMATION_RUN_CANCELLED_ERROR
  })
  const cancelled = { ...work }
  await writer.updateRun({ runId: 'run-0', status: 'completed' })
  await writer.updateRun({ runId: 'run-0', status: 'dispatched' })
  return {
    cancel: cancelled,
    late: {
      flushes: work.flushes - cancelled.flushes,
      announcements: work.announcements - cancelled.announcements
    }
  }
}

it('saves and announces nothing for results that arrive after a cancel, at 10,000 and 100,000 runs', async () => {
  for (const retained of [10_000, 100_000]) {
    expect(await lateCompletionWork(retained)).toEqual({
      cancel: { flushes: 1, announcements: 1 },
      late: { flushes: 0, announcements: 0 }
    })
  }
})
