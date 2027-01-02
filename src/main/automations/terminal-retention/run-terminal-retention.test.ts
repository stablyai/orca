import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { createRunTerminalRetention, type RunTerminalRetentionDeps } from './run-terminal-retention'

function completedRun(): AutomationRun {
  return {
    id: 'run',
    automationId: 'automation',
    title: 'Automation run',
    scheduledFor: 1,
    status: 'completed',
    trigger: 'scheduled',
    workspaceId: 'workspace',
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: 'tab',
    terminalPaneKey: 'tab:pane',
    terminalPtyId: 'pty',
    outputSnapshot: null,
    usage: null,
    error: null,
    createdAt: 1,
    startedAt: 1,
    dispatchedAt: 1
  }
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

function drainWith(overrides: Partial<RunTerminalRetentionDeps> = {}): Promise<number> {
  return createRunTerminalRetention({
    ...retentionDeps(completedRun()),
    ...overrides
  }).drain()
}

describe('run terminal retention', () => {
  it('never releases a completed run whose pane still runs the work its turn left behind', async () => {
    expect(await drainWith({ runPaneHoldsLiveWork: () => true })).toBe(0)
    expect(await drainWith()).toBe(1)
  })

  it('keeps a run terminal its user opens while the idle shell probe is pending', async () => {
    let clientUse: 'used' | 'unused' = 'unused'
    expect(
      await drainWith({
        runPaneHoldsLiveWork: () => true,
        terminalClientUse: () => clientUse,
        shellAloneAtPrompt: async () => {
          clientUse = 'used'
          return true
        }
      })
    ).toBe(0)
    expect(
      await drainWith({ runPaneHoldsLiveWork: () => true, shellAloneAtPrompt: async () => true })
    ).toBe(1)
  })
  it('never closes a PTY a person typed in during an earlier run that a later run reuses', async () => {
    const earlier = {
      ...completedRun(),
      id: 'earlier',
      session: { phase: 'interactive', since: 1 }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retention reads only these fields.
    const later = { ...completedRun(), id: 'later', dispatchedAt: 2 } as AutomationRun
    const closed: string[] = []
    await createRunTerminalRetention({
      ...retentionDeps(later),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retention reads only these fields.
      listRuns: () => [earlier as AutomationRun, later],
      closeDefaults: () => ({ idleMinutes: 1 }),
      observeRunSession: () => ({ phase: 'idle', since: 2, typedByUser: false }),
      closeRunTab: async (run) => {
        closed.push(run.id)
        return 'closed'
      },
      now: () => 10 * 60_000
    }).sweep()
    expect(closed).toEqual([])
  })
  it('saves the timer reason after the screen read and before the stop, and withdraws it when the close is refused', async () => {
    const log: string[] = []
    await createRunTerminalRetention({
      ...retentionDeps(completedRun()),
      closeDefaults: () => ({ idleMinutes: 1 }),
      observeRunSession: () => ({ phase: 'idle', since: 1, typedByUser: false }),
      recordRunSession: async (_run, session) => {
        log.push(`record ${session.closedReason ?? 'none'}`)
      },
      closeRunTab: async (_run, _reason, _observed, beforeStop) => {
        // An exit of the session's own while its screen is read is not the timer's.
        log.push('read screen')
        await beforeStop()
        log.push('close')
        return false
      },
      now: () => 10 * 60_000
    }).sweep()
    expect(log).toEqual(['read screen', 'record idle', 'close', 'record none'])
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
