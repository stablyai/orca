import { expect, it } from 'vitest'
import {
  AUTOMATION_RUN_CANCELLED_ERROR,
  type AutomationRun
} from '#shared/automations/history/automation-run'
import { automationRunFailure } from '#shared/automations/history/automation-run-failure-copy'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { listAutomations } from './automation-definition-operations'
import {
  listAutomationRuns,
  listAutomationRunsByAutomation,
  updateAutomationRun,
  type AutomationRunOperations
} from './automation-run-operations'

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

it('lists runs and automations as last written, whatever a caller did with an earlier list', () => {
  const run = (id: string, automationId: string, createdAt: number): AutomationRun => ({
    ...terminalRunMidTurn(),
    id,
    automationId,
    createdAt
  })
  const unreadable = run('run-3', 'auto-2', 3_000)
  Object.defineProperty(unreadable, 'precheckResult', {
    get: () => {
      throw new Error('unreadable run')
    }
  })
  const operations = operationsHolding(run('run-1', 'auto-1', 1_000))
  const { state } = operations
  state.automationRuns = [...state.automationRuns, run('run-2', 'auto-1', 2_000), unreadable]
  const ids = () => listAutomationRuns(state, 'auto-1').map(({ id, status }) => `${id} ${status}`)

  // Another automation's run is never read for this one's, and an unwritten history is sorted once.
  expect(ids()).toEqual(['run-2 dispatched', 'run-1 dispatched'])
  expect(listAutomationRuns(state, 'auto-1')).toBe(listAutomationRuns(state, 'auto-1'))
  const grouped = listAutomationRunsByAutomation(state, ['auto-1', 'auto-9'])
  expect([...grouped.keys()]).toEqual(['auto-1'])
  grouped.clear()
  updateAutomationRun(operations, { runId: 'run-1', status: 'completed', error: null })
  expect(ids()).toEqual(['run-2 dispatched', 'run-1 completed'])

  const named = (...names: string[]) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a listing reads only these fields.
    names.map((name) => ({ name })) as PersistedState['automations']
  state.automations = named('Weekly', 'Daily')
  const listed = listAutomations(state)
  listed[0] = listed[1]
  expect(listAutomations(state).map(({ name }) => name)).toEqual(['Daily', 'Weekly'])
  state.automations = named('Hourly')
  expect(listAutomations(state).map(({ name }) => name)).toEqual(['Hourly'])
})
