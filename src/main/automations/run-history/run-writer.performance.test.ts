// Perf contract: a run result that arrives after the run was cancelled changes nothing, yet it saved the
// whole profile (every retained run serialized on main) and announced a change (#52857).

import { expect, it } from 'vitest'
import {
  AUTOMATION_RUN_CANCELLED_ERROR,
  type AutomationRun,
  type AutomationDispatchResult
} from '../../../shared/automations/history/automation-run'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import {
  updateAutomationRun,
  type AutomationRunOperations
} from '../../persistence/scheduling-automations/automation-run-operations'
import { cancelAutomationRun } from './automation-run-cancel'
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

it('awaits durable flush on retry and concurrent cancel until persisted, then skips later unchanged results', async () => {
  // 1. Failed flush on cancel -> retry must flush and persist dispatch_failed; later result still skips.
  const retryOps: AutomationRunOperations = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: run update reads and writes only these fields.
    state: { automations: [], automationRuns: [run(0)] } as unknown as PersistedState,
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
  let persistedStatus = retryOps.state.automationRuns[0].status
  let flushes = 0
  let announcements = 0
  let failNextFlush = true
  const retryWriter = createAutomationRunWriter(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateRun calls only these store methods.
    {
      parts: {
        automations: {
          updateAutomationRun: (result: AutomationDispatchResult) =>
            updateAutomationRun(retryOps, result)
        }
      },
      automationChangeSelector: () => null,
      flushPendingOrThrowAsync: async () => {
        flushes++
        if (failNextFlush) {
          failNextFlush = false
          throw new Error('simulated_flush_failure')
        }
        persistedStatus = retryOps.state.automationRuns[0].status
      }
    } as unknown as Parameters<typeof createAutomationRunWriter>[0],
    () => {
      announcements++
    }
  )
  const retryService = {
    markDispatchResult: (result: Parameters<typeof retryWriter.updateRun>[0]) =>
      retryWriter.updateRun(result)
  }

  await expect(cancelAutomationRun(retryService, 'auto-0', 'missing-run')).rejects.toThrow(
    'Automation run not found.'
  )
  await expect(cancelAutomationRun(retryService, 'other-auto', 'run-0')).rejects.toThrow(
    'Automation run not found.'
  )

  const startingOps: AutomationRunOperations = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: run update reads and writes only these fields.
    state: {
      automations: [],
      automationRuns: [{ ...run(0), status: 'dispatching' }]
    } as unknown as PersistedState,
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
  const startingWriter = createAutomationRunWriter(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateRun calls only these store methods.
    {
      parts: {
        automations: {
          updateAutomationRun: (result: AutomationDispatchResult) =>
            updateAutomationRun(startingOps, result)
        }
      },
      automationChangeSelector: () => null,
      flushPendingOrThrowAsync: async () => {}
    } as unknown as Parameters<typeof createAutomationRunWriter>[0],
    () => {}
  )
  await expect(
    cancelAutomationRun(
      { markDispatchResult: (result) => startingWriter.updateRun(result) },
      'auto-0',
      'run-0'
    )
  ).rejects.toThrow('This run is still starting. Cancel it once it has started.')

  await expect(cancelAutomationRun(retryService, 'auto-0', 'run-0')).rejects.toThrow(
    'simulated_flush_failure'
  )
  expect(persistedStatus).toBe('dispatched')
  expect(announcements).toBe(0)

  const retried = await cancelAutomationRun(retryService, 'auto-0', 'run-0')
  expect(retried.status).toBe('dispatch_failed')
  expect(persistedStatus).toBe('dispatch_failed')
  expect(flushes).toBe(2)
  expect(announcements).toBe(1)

  // Once durable, a repeat cancel and a late unchanged result skip flushing and announcing.
  const repeatCancel = await cancelAutomationRun(retryService, 'auto-0', 'run-0')
  expect(repeatCancel).toBe(retryOps.state.automationRuns[0])
  expect(flushes).toBe(2)
  expect(announcements).toBe(1)

  await retryWriter.updateRun({
    runId: 'run-0',
    status: 'dispatch_failed',
    error: 'Late failure after durable cancel'
  })
  expect(flushes).toBe(2)
  expect(announcements).toBe(1)

  // 2. Concurrent cancel while first flush is still in flight must wait for the flush barrier.
  const concurrentOps: AutomationRunOperations = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: run update reads and writes only these fields.
    state: { automations: [], automationRuns: [run(0)] } as unknown as PersistedState,
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
  let concurrentPersisted = concurrentOps.state.automationRuns[0].status
  let concurrentAnnouncements = 0
  let releaseFlush!: () => void
  const flushBarrier = new Promise<void>((resolve) => {
    releaseFlush = resolve
  })
  const concurrentWriter = createAutomationRunWriter(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateRun calls only these store methods.
    {
      parts: {
        automations: {
          updateAutomationRun: (result: AutomationDispatchResult) =>
            updateAutomationRun(concurrentOps, result)
        }
      },
      automationChangeSelector: () => null,
      flushPendingOrThrowAsync: async () => {
        await flushBarrier
        concurrentPersisted = concurrentOps.state.automationRuns[0].status
      }
    } as unknown as Parameters<typeof createAutomationRunWriter>[0],
    () => {
      concurrentAnnouncements++
    }
  )
  let concurrentCommits = 0
  const concurrentService = {
    markDispatchResult: async (result: Parameters<typeof concurrentWriter.commitRun>[0]) => {
      const { run: updated, committed } = await concurrentWriter.commitRun(result)
      if (committed) {
        concurrentCommits++
      }
      return updated
    }
  }

  let secondResolved = false
  const firstCancel = cancelAutomationRun(concurrentService, 'auto-0', 'run-0')
  const secondCancel = cancelAutomationRun(concurrentService, 'auto-0', 'run-0').then((res) => {
    secondResolved = true
    return res
  })
  await Promise.resolve()
  await Promise.resolve()
  expect(secondResolved).toBe(false)
  expect(concurrentPersisted).toBe('dispatched')

  releaseFlush()
  const [r1, r2] = await Promise.all([firstCancel, secondCancel])
  expect(r1.status).toBe('dispatch_failed')
  expect(r2.status).toBe('dispatch_failed')
  expect(concurrentPersisted).toBe('dispatch_failed')
  expect(concurrentAnnouncements).toBe(1)
  expect(concurrentCommits).toBe(1)
})
