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
  const work = { mutations: 0, syncFlushes: 0, flushes: 0, announcements: 0 }
  const operations: AutomationRunOperations = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run update reads and writes only these two fields of the state.
    state: {
      automations: [],
      automationRuns: Array.from({ length: retained }, (_, index) => run(index))
    } as unknown as PersistedState,
    flush: () => {
      work.syncFlushes++
    },
    recordAutomationRunsMutation: () => {
      work.mutations++
    },
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
  const writer = createAutomationRunWriter(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run update path calls only these store methods.
    {
      updateAutomationRun: (result) => updateAutomationRun(operations, result),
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
  const runsBeforeLate = operations.state.automationRuns
  const cancelledRun = operations.state.automationRuns[0]
  await writer.updateRun({ runId: 'run-0', status: 'completed' })
  await writer.updateRun({ runId: 'run-0', status: 'dispatched' })
  await writer.updateRun({
    runId: 'run-0',
    status: 'dispatch_failed',
    error: 'Bot launch failed after cancel'
  })
  const identitiesPreserved =
    operations.state.automationRuns === runsBeforeLate &&
    operations.state.automationRuns[0] === cancelledRun
  const late = {
    mutations: work.mutations - cancelled.mutations,
    syncFlushes: work.syncFlushes - cancelled.syncFlushes,
    flushes: work.flushes - cancelled.flushes,
    announcements: work.announcements - cancelled.announcements
  }
  const beforeControls = { ...work }
  await writer.updateRun({
    runId: 'run-0',
    status: 'dispatch_failed',
    terminalSessionId: 'term-1',
    terminalPaneKey: 'pane-1',
    terminalPtyId: 'pty-1'
  })
  await writer.updateRun({
    runId: 'run-0',
    status: 'dispatch_failed',
    outputSnapshot: {
      format: 'plain_text',
      content: 'partial output',
      capturedAt: 100,
      truncated: false
    }
  })
  await writer.updateRun({
    runId: 'run-0',
    status: 'dispatch_failed',
    usage: {
      status: 'unavailable',
      provider: null,
      model: null,
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      reasoningOutputTokens: null,
      totalTokens: null,
      estimatedCostUsd: null,
      estimatedCostSource: null,
      providerSessionId: null,
      attribution: null,
      collectedAt: 200,
      unavailableReason: 'run_not_finished',
      unavailableMessage: null
    }
  })
  const finalRun = operations.state.automationRuns[0]
  return {
    cancel: cancelled,
    late,
    identitiesPreserved,
    controls: {
      mutations: work.mutations - beforeControls.mutations,
      flushes: work.flushes - beforeControls.flushes,
      announcements: work.announcements - beforeControls.announcements,
      error: finalRun.error,
      terminalSessionId: finalRun.terminalSessionId,
      output: finalRun.outputSnapshot?.content ?? null,
      usageStatus: finalRun.usage?.status ?? null
    }
  }
}

it('saves and announces nothing for results that arrive after a cancel, at 10,000 and 100,000 runs', async () => {
  for (const retained of [10_000, 100_000]) {
    expect(await lateCompletionWork(retained)).toEqual({
      cancel: { mutations: 1, syncFlushes: 1, flushes: 1, announcements: 1 },
      late: { mutations: 0, syncFlushes: 0, flushes: 0, announcements: 0 },
      identitiesPreserved: true,
      controls: {
        mutations: 3,
        flushes: 3,
        announcements: 3,
        error: AUTOMATION_RUN_CANCELLED_ERROR,
        terminalSessionId: 'term-1',
        output: 'partial output',
        usageStatus: 'unavailable'
      }
    })
  }
})
