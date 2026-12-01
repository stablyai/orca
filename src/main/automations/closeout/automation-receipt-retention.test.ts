import { describe, expect, it } from 'vitest'
import { createRunTerminalRetention } from '../terminal-retention/run-terminal-retention'
import { pruneAutomationRuns } from '../../../shared/automations/history/automation-run-retention'
import { ownedRun, runFixture } from './automation-closeout.test-fixture'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'

describe('receipt closeout retention ownership', () => {
  it('keeps unsupported/no-receipt/failed terminals and history through drain, rollback and restart', async () => {
    const runs: AutomationRun[] = ['completed', 'dispatch_failed'].map((status, index) => ({
      ...ownedRun(),
      id: `owned-${index}`,
      status: status === 'completed' ? 'completed' : 'dispatch_failed',
      sessionKind: 'terminal',
      terminalPaneKey: `owned-pane-${index}`,
      terminalPtyId: `owned-pty-${index}`
    }))
    runs.push({
      ...runFixture(),
      id: 'legacy',
      status: 'completed',
      sessionKind: 'terminal',
      terminalPaneKey: 'legacy-pane',
      terminalPtyId: 'legacy-pty'
    })
    const retired: string[] = []
    const makeRetention = () =>
      createRunTerminalRetention({
        listRuns: () => runs,
        terminalClientUse: () => 'unused',
        runTerminalAlive: () => true,
        runPaneKept: () => true,
        shellAloneAtPrompt: async () => true,
        closeRunTerminal: async (run) => {
          retired.push(run.id)
          return true
        },
        runOwnsWorkspace: () => false,
        sleepRunWorkspace: async () => {
          throw new Error('Unexpected sleep')
        },
        forgetRunTerminal: async (run) => {
          retired.push(`forget:${run.id}`)
        },
        inAutomationLane: async (_id, operation) => operation()
      })
    expect(await makeRetention().drain()).toBe(1)
    expect(retired).toEqual(['legacy', 'forget:legacy'])
    runs.pop()
    expect(await makeRetention().drain()).toBe(0)
    expect(pruneAutomationRuns(runs, 0).map((run) => run.id)).toEqual(['owned-0', 'owned-1'])
  })

  it('does not retire an unmarked row that aliases a receipt-owned pane', async () => {
    const owned = { ...ownedRun(), terminalPaneKey: 'pane-1', terminalPtyId: 'pty-1' }
    const alias = {
      ...runFixture(),
      id: 'alias',
      createdAt: 200,
      terminalPaneKey: 'pane-1',
      terminalPtyId: 'pty-1'
    }
    const retired: string[] = []
    const retention = createRunTerminalRetention({
      listRuns: () => [owned, { ...alias, status: 'completed' }],
      terminalClientUse: () => 'unused',
      runTerminalAlive: () => false,
      runPaneKept: () => false,
      shellAloneAtPrompt: async () => true,
      closeRunTerminal: async (run) => {
        retired.push(run.id)
        return true
      },
      runOwnsWorkspace: () => false,
      sleepRunWorkspace: async () => true,
      forgetRunTerminal: async (run) => {
        retired.push(`forget:${run.id}`)
      },
      inAutomationLane: async (_id, operation) => operation()
    })
    expect(await retention.drain()).toBe(0)
    expect(retired).toEqual([])
  })
})
