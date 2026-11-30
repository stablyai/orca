import { expect, it } from 'vitest'
import {
  AUTOMATION_RUN_CANCELLED_ERROR,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { updateAutomationRun, type AutomationRunOperations } from './automation-run-operations'

function chatRunMidTurn(): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'auto-1',
    title: 'Nightly',
    scheduledFor: 1_000,
    status: 'dispatched',
    trigger: 'manual',
    workspaceId: 'ws-1',
    sessionKind: 'chat',
    chatSessionId: 'chat-1',
    terminalSessionId: null,
    terminalPaneKey: null,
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
    state: { automations: [], automationRuns: [chatRunMidTurn()] } as unknown as PersistedState,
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

  expect(operations.state.automationRuns[0].status).toBe('dispatch_failed')
  expect(operations.state.automationRuns[0].error).toBe(AUTOMATION_RUN_CANCELLED_ERROR)
})
