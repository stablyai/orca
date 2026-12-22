import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { createRunTerminalRetention, type RunTerminalRetentionDeps } from './run-terminal-retention'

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

function retentionDeps(run: AutomationRun): RunTerminalRetentionDeps {
  return {
    listRuns: () => [run],
    ownsRunChat: () => false,
    findAutomation: () => undefined,
    closeDefaults: () => ({}),
    observeRunSession: () => ({ phase: 'idle', since: null, typedByUser: false }),
    viewedNow: () => false,
    closeRunTab: async () => 'closed',
    recordRunSession: async () => {},
    terminalClientUse: () => 'unused',
    runTerminalAlive: () => true,
    runPaneKept: () => true,
    runPaneHoldsLiveWork: () => false,
    shellAloneAtPrompt: async () => false,
    closeRunTerminal: async () => true,
    runOwnsWorkspace: () => false,
    sleepRunWorkspace: async () => true,
    forgetRunTerminal: async () => {},
    inAutomationLane: (_id, operation) => operation()
  }
}

function drainWith(holdsLiveWork: boolean): Promise<number> {
  return createRunTerminalRetention({
    ...retentionDeps(completedRun()),
    runPaneHoldsLiveWork: () => holdsLiveWork
  }).drain()
}

describe('run terminal retention', () => {
  it('never releases a completed run whose pane still runs the work its turn left behind', async () => {
    expect(await drainWith(true)).toBe(0)
    expect(await drainWith(false)).toBe(1)
  })
  it('ends a run chat session once its tab is gone, even while the run is still dispatched', async () => {
    const forgotten: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retention reads only these fields.
    const chatRun = {
      ...completedRun(),
      status: 'dispatched',
      terminalPaneKey: null,
      terminalPtyId: null,
      sessionKind: 'chat',
      chatSessionId: 'chat'
    } as AutomationRun
    await createRunTerminalRetention({
      ...retentionDeps(chatRun),
      ownsRunChat: () => true,
      runTerminalAlive: () => false,
      forgetRunTerminal: async (run) => {
        forgotten.push(run.id)
      }
    }).sweep()
    expect(forgotten).toEqual(['run'])
  })
})
