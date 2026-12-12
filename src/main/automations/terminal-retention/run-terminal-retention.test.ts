import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { createRunTerminalRetention } from './run-terminal-retention'

function completedRun(): AutomationRun {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retention reads only these fields.
  return {
    id: 'run',
    automationId: 'automation',
    status: 'completed',
    terminalPaneKey: 'tab:pane',
    terminalPtyId: 'pty',
    createdAt: 1,
    startedAt: 1,
    dispatchedAt: 1
  } as AutomationRun
}

function drainWith(holdsLiveWork: boolean): Promise<number> {
  return createRunTerminalRetention({
    listRuns: () => [completedRun()],
    ownsRunChat: () => false,
    findAutomation: () => undefined,
    closeDefaults: () => ({}),
    observeRunSession: () => ({ phase: 'idle', since: null, typedByUser: false }),
    viewedNow: () => false,
    closeRunTab: async () => true,
    recordRunSession: async () => {},
    terminalClientUse: () => 'unused',
    runTerminalAlive: () => true,
    runPaneKept: () => true,
    runPaneHoldsLiveWork: () => holdsLiveWork,
    shellAloneAtPrompt: async () => false,
    closeRunTerminal: async () => true,
    runOwnsWorkspace: () => false,
    sleepRunWorkspace: async () => true,
    forgetRunTerminal: async () => {},
    inAutomationLane: (_id, operation) => operation()
  }).drain()
}

describe('run terminal retention', () => {
  it('never releases a completed run whose pane still runs the work its turn left behind', async () => {
    expect(await drainWith(true)).toBe(0)
    expect(await drainWith(false)).toBe(1)
  })
})
