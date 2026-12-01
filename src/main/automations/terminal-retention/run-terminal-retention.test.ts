import { describe, expect, it, vi } from 'vitest'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { createRunTerminalRetention, type RunTerminalRetentionDeps } from './run-terminal-retention'

function run(index: number): AutomationRun {
  return {
    id: `run-${index}`,
    automationId: 'auto-1',
    title: `Run ${index}`,
    scheduledFor: index,
    status: 'completed',
    trigger: 'scheduled',
    workspaceId: `ws-${index}`,
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: `tab-${index}:leaf-1`,
    terminalPtyId: `pty-${index}`,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: index,
    dispatchedAt: index,
    createdAt: index
  }
}

function retention(
  runs: AutomationRun[],
  sleep: Awaited<ReturnType<RunTerminalRetentionDeps['sleepRunWorkspace']>>,
  overrides: Partial<RunTerminalRetentionDeps> = {}
) {
  const mocks = {
    closeRunTerminal: vi.fn(async (_run: AutomationRun) => true),
    sleepRunWorkspace: vi.fn(async (_run: AutomationRun) => sleep),
    forgetRunTerminal: vi.fn(async (_run: AutomationRun, _keepPane?: boolean) => {})
  }
  const deps: RunTerminalRetentionDeps = {
    ...mocks,
    listRuns: () => runs,
    terminalClientUse: () => 'unused' as const,
    runTerminalAlive: () => true,
    runPaneKept: () => false,
    shellAloneAtPrompt: async () => false,
    runOwnsWorkspace: () => true,
    inAutomationLane: <T>(_id: string, op: () => Promise<T>) => op(),
    ...overrides
  }
  return { deps: mocks, retention: createRunTerminalRetention(deps) }
}

describe('run terminal retention', () => {
  it('closes the run pane when another live terminal refuses its workspace sleep', async () => {
    const runs = [1, 2, 3, 4].map(run)
    const { deps, retention: r } = retention(runs, 'shared')

    expect(await r.drain()).toBe(4)
    expect(deps.closeRunTerminal).toHaveBeenCalledTimes(4)
    expect(deps.forgetRunTerminal).toHaveBeenCalledTimes(4)
  })

  it('keeps the three newest runs and releases the older ones on a sweep', async () => {
    let clock = 0
    const runs = [1, 2, 3, 4, 5].map(run)
    const { deps, retention: r } = retention(runs, 'shared', { now: () => clock })

    await r.sweep()
    clock = 11 * 60_000
    await r.sweep()

    expect(deps.closeRunTerminal.mock.calls.map(([closed]) => closed.id).sort()).toEqual([
      'run-1',
      'run-2'
    ])
  })

  it('sleeps instead of closing when the run is alone in its workspace', async () => {
    const { deps, retention: r } = retention([run(1)], 'slept')

    expect(await r.drain()).toBe(1)
    expect(deps.closeRunTerminal).not.toHaveBeenCalled()
    expect(deps.forgetRunTerminal).not.toHaveBeenCalled()
  })

  it('retries later when the sleep fails', async () => {
    const { deps, retention: r } = retention([run(1)], 'failed')

    expect(await r.drain()).toBe(0)
    expect(deps.closeRunTerminal).not.toHaveBeenCalled()
  })

  it('never closes a terminal someone opened', async () => {
    const { deps, retention: r } = retention([run(1)], 'shared', {
      terminalClientUse: () => 'used'
    })

    expect(await r.drain()).toBe(0)
    expect(deps.sleepRunWorkspace).not.toHaveBeenCalled()
    expect(deps.closeRunTerminal).not.toHaveBeenCalled()
  })
})
