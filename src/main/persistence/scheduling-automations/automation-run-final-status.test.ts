import { expect, it } from 'vitest'
import {
  AUTOMATION_RUN_CANCELLED_ERROR,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import { automationRunFailure } from '../../../shared/automations/history/automation-run-failure-copy'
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

function operationsHolding(run: AutomationRun): AutomationRunOperations {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run update reads and writes only these two fields of the state.
    state: { automations: [], automationRuns: [run] } as unknown as PersistedState,
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
}

it('keeps a cancelled run cancelled when its launch, watcher or agent answers late', () => {
  const operations = operationsHolding(terminalRunMidTurn())

  updateAutomationRun(operations, {
    runId: 'run-1',
    status: 'dispatch_failed',
    ...automationRunFailure('runCancelled')
  })
  updateAutomationRun(operations, { runId: 'run-1', status: 'dispatched' })
  // An agent still running after the cancel reports its own failure.
  updateAutomationRun(operations, {
    runId: 'run-1',
    status: 'dispatch_failed',
    ...automationRunFailure('agentNoCompletion'),
    providerDetail: 'Selected model is at capacity.'
  })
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
  expect(run.errorCode).toBe('runCancelled')
  expect(run).not.toHaveProperty('providerDetail')
  expect(run.terminalPaneKey).toBeNull()
})

it("keeps a failed run's provider detail through rewrites of its error, and drops it with a new error", () => {
  const operations = operationsHolding(terminalRunMidTurn())
  const failure = automationRunFailure('agentDidNotComplete', { agent: 'Codex' })
  const detail = () => operations.state.automationRuns[0]?.providerDetail
  updateAutomationRun(operations, {
    runId: 'run-1',
    status: 'dispatch_failed',
    ...failure,
    providerDetail: 'Selected model is at capacity.'
  })
  // Usage collection rewrites the run with its stored error and nothing else about it.
  updateAutomationRun(operations, {
    runId: 'run-1',
    status: 'dispatch_failed',
    error: failure.error
  })
  expect(detail()).toBe('Selected model is at capacity.')
  updateAutomationRun(operations, {
    runId: 'run-1',
    status: 'dispatch_failed',
    ...automationRunFailure('agentNoCompletion')
  })
  expect(detail()).toBeUndefined()
})

it('keeps a completed run completed when terminal retention forgets it from a dispatched snapshot', () => {
  const operations = operationsHolding({ ...terminalRunMidTurn(), terminalPtyId: 'pty-1' })
  const forgotten = { terminalSessionId: null, terminalPaneKey: null, terminalPtyId: null }
  const run = () => operations.state.automationRuns[0]

  updateAutomationRun(operations, { runId: 'run-1', status: 'completed', error: null })
  updateAutomationRun(operations, {
    runId: 'run-1',
    status: 'dispatch_failed',
    error: 'The agent exited without reporting completion.',
    ...forgotten
  })
  expect(run()).toMatchObject({ status: 'completed', error: null, terminalPtyId: 'pty-1' })

  // The next sweep reads the completed run and forgets the terminal under that status.
  updateAutomationRun(operations, {
    runId: 'run-1',
    status: 'completed',
    error: null,
    ...forgotten
  })
  expect(run()).toMatchObject({ status: 'completed', error: null, ...forgotten })
})

it("keeps the observer's saved output over retention's earlier screen, and fills an empty one", () => {
  const operations = operationsHolding(terminalRunMidTurn())
  const screen = (content: string) => ({
    format: 'plain_text' as const,
    content,
    capturedAt: 2_000,
    truncated: false
  })
  const retentionScreen = {
    runId: 'run-1',
    status: 'dispatched' as const,
    yieldsToFinal: true as const
  }
  updateAutomationRun(operations, {
    runId: 'run-1',
    status: 'completed',
    outputSnapshot: screen('answer')
  })
  updateAutomationRun(operations, { ...retentionScreen, outputSnapshot: screen('earlier') })
  expect(operations.state.automationRuns[0].outputSnapshot?.content).toBe('answer')

  const empty = operationsHolding(terminalRunMidTurn())
  updateAutomationRun(empty, { ...retentionScreen, outputSnapshot: screen('screen') })
  expect(empty.state.automationRuns[0].outputSnapshot?.content).toBe('screen')
})
