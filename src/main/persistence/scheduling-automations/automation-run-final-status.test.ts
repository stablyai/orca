import { expect, it } from 'vitest'
import {
  AUTOMATION_RUN_CANCELLED_ERROR,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { updateAutomationRun, type AutomationRunOperations } from './automation-run-operations'

function terminalRunMidTurn(): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'auto-1',
    title: 'Nightly',
    scheduledFor: 1_000,
    status: 'dispatched',
    trigger: 'manual',
    workspaceId: 'ws-1',
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: 'tab-1',
    terminalPaneKey: 'tab-1:1',
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 1_000,
    dispatchedAt: 1_000,
    createdAt: 1_000
  }
}

it('keeps a cancelled run cancelled when its launch, watcher or agent answers late', () => {
  const operations: AutomationRunOperations = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run update reads and writes only these two fields of the state.
    state: { automations: [], automationRuns: [terminalRunMidTurn()] } as unknown as PersistedState,
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }

  updateAutomationRun(operations, {
    runId: 'run-1',
    status: 'dispatch_failed',
    error: AUTOMATION_RUN_CANCELLED_ERROR
  })
  updateAutomationRun(operations, { runId: 'run-1', status: 'dispatched' })
  updateAutomationRun(operations, { runId: 'run-1', status: 'completed' })
  // Terminal retention forgets a closed run terminal with the run's own status.
  updateAutomationRun(operations, {
    runId: 'run-1',
    status: 'dispatch_failed',
    error: null,
    terminalPaneKey: null
  })

  const [run] = operations.state.automationRuns
  expect(run.status).toBe('dispatch_failed')
  expect(run.error).toBe(AUTOMATION_RUN_CANCELLED_ERROR)
  expect(run.terminalPaneKey).toBeNull()
})
