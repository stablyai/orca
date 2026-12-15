import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Repo } from '../../../shared/repository/repo-types'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { AutomationDispatchRefusedError } from '../dispatch/automation-launch-runner'
import type { AutomationRepoRunTarget } from '../ownership/run-target-resolution'
import { createAutomationLaunchGate } from './automation-launch-gate'
import { launchAutomationTerminalAgent } from './automation-terminal-launch'

const deliverPromptMock = vi.fn<() => Promise<boolean>>()
const codexPaneAccounts = new Map<string, string>()

vi.mock('../../codex/configuration/homes/codex-pane-account-registry', () => ({
  readCodexPaneAccount: async (ptyId: string) => {
    const accountId = codexPaneAccounts.get(ptyId)
    return accountId === undefined ? undefined : { selectionKey: 'host', accountId }
  }
}))

vi.mock('../../runtime/rpc/methods/agent-launch/agent-launch-terminal-prompt', () => ({
  deliverTerminalAgentLaunchPrompt: () => deliverPromptMock()
}))

const repo: Repo = {
  id: 'r1',
  path: '/repo',
  displayName: 'repo',
  badgeColor: '#fff',
  addedAt: 1,
  connectionId: null
}
const target: AutomationRepoRunTarget = { ok: true, cwd: repo.path, repo }

function previousRun(overrides: Partial<AutomationRun> = {}): AutomationRun {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse reads only these run fields.
  return {
    id: 'run-prev',
    automationId: 'auto-1',
    workspaceId: 'r1::wt1',
    status: 'completed',
    terminalSessionId: 'tab-1',
    terminalPaneKey: 'pane-1',
    terminalPtyId: 'pty-1',
    createdAt: 1,
    startedAt: 1,
    dispatchedAt: 100,
    ...overrides
  } as AutomationRun
}

const FIXED_NOW = 1_700_000_000_000

function statusRow(overrides: Partial<AgentStatusIpcPayload>): AgentStatusIpcPayload {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse reads only these status fields.
  return {
    paneKey: 'pane-1',
    state: 'done',
    agentType: 'claude',
    receivedAt: FIXED_NOW,
    stateStartedAt: FIXED_NOW,
    connectionId: null,
    ...overrides
  } as AgentStatusIpcPayload
}

function makeHarness(options: {
  agentId?: Automation['agentId']
  rows?: readonly AgentStatusIpcPayload[]
  live?: boolean
  foreground?: 'agent' | 'shell' | 'unknown'
  exactForeground?: 'agent' | 'shell' | 'unknown'
  provesAgent?: boolean
  tuiIdleSatisfied?: boolean
  tuiIdleBlockedReason?: string
  runs?: readonly AutomationRun[]
}) {
  const launchAgentTerminal = vi.fn(async () => ({
    handle: 'term-fresh',
    tabId: 'tab-fresh',
    paneKey: 'pane-fresh',
    ptyId: 'pty-fresh',
    worktreeId: 'r1::wt1',
    title: 'Nightly'
  }))
  const waitForTerminal = vi.fn(async () => ({
    satisfied: options.tuiIdleSatisfied ?? true,
    ...(options.tuiIdleBlockedReason ? { blockedReason: options.tuiIdleBlockedReason } : {})
  }))
  let live = options.live ?? true
  const runtime = {
    resolveManagedTerminalWorkspaceTarget: async () => ({
      scope: { folderWorkspace: null },
      managedWorktree: {
        id: 'r1::wt1',
        repoId: 'r1',
        path: repo.path,
        hostId: 'local',
        displayName: 'wt1'
      }
    }),
    getAgentStatusRowsForPane: () => options.rows ?? [],
    getTerminalHandleForPaneKey: () => (live ? 'term-1' : null),
    getTerminalPtyIdForHandle: () => (live ? 'pty-1' : null),
    getPtyLivenessVerdict: () => ({ status: live ? 'live' : 'exited' }),
    getTerminalWorktreeIdForHandle: () => 'r1::wt1',
    getPtyExecutionHostMetadata: () => ({ executionHostId: 'local' }),
    readLaunchedAgentForeground: vi.fn(async () => options.foreground ?? 'agent'),
    readCommandMarkForeground: vi.fn(async () => options.exactForeground ?? 'agent'),
    launchedAgentHostProvesAgent: () => options.provesAgent ?? true,
    waitForTerminal,
    launchAgentTerminal,
    deliverStartupFollowup: vi.fn(async () => true),
    requireStore: () => ({ getSettings: () => ({ activeCodexManagedAccountId: 'account-b' }) })
  }

  const runLaunch = () =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse calls only the runtime methods defined above.
    launchAutomationTerminalAgent(runtime as unknown as OrcaRuntimeService, {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal launch reads only these automation fields.
      automation: {
        id: 'auto-1',
        name: 'Nightly',
        agentId: options.agentId ?? 'claude',
        prompt: 'Check status',
        workspaceMode: 'existing',
        workspaceId: 'r1::wt1',
        reuseSession: true
      } as unknown as Automation,
      run: { id: 'run-2', title: 'Nightly', scheduledFor: 0, trigger: 'scheduled' },
      target,
      runs: options.runs ?? [previousRun()],
      gate: createAutomationLaunchGate(() => true)
    })

  return {
    runLaunch,
    launchAgentTerminal,
    waitForTerminal,
    setLive: (next: boolean) => {
      live = next
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(FIXED_NOW)
  deliverPromptMock.mockReset()
  deliverPromptMock.mockResolvedValue(true)
  codexPaneAccounts.clear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('reusable terminal automation dispatch', () => {
  it('opens a fresh tab when the reused Codex pane runs on an account no longer selected', async () => {
    const { runLaunch, launchAgentTerminal } = makeHarness({
      agentId: 'codex',
      rows: [statusRow({ agentType: 'codex' })]
    })

    codexPaneAccounts.set('pty-1', 'account-a')
    expect((await runLaunch()).terminalHandle).toBe('term-fresh')
    expect(launchAgentTerminal).toHaveBeenCalledTimes(1)

    codexPaneAccounts.set('pty-1', 'account-b')
    expect((await runLaunch()).terminalHandle).toBe('term-1')
  })

  it('keeps reusing the Codex pane when no launch account is recorded for it', async () => {
    const { runLaunch, launchAgentTerminal } = makeHarness({
      agentId: 'codex',
      rows: [statusRow({ agentType: 'codex' })]
    })

    expect((await runLaunch()).terminalHandle).toBe('term-1')
    expect(launchAgentTerminal).not.toHaveBeenCalled()
    expect(deliverPromptMock).toHaveBeenCalledTimes(1)
  })

  it('refuses with sessionBusy instead of a parallel run when the busy Codex pane runs on an account no longer selected', async () => {
    const { runLaunch, launchAgentTerminal } = makeHarness({
      agentId: 'codex',
      rows: [statusRow({ agentType: 'codex', state: 'working' })],
      foreground: 'agent'
    })

    codexPaneAccounts.set('pty-1', 'account-a')
    await expect(runLaunch()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AutomationDispatchRefusedError && err.failure.errorCode === 'sessionBusy'
    )
    expect(launchAgentTerminal).not.toHaveBeenCalled()
    expect(deliverPromptMock).not.toHaveBeenCalled()
  })

  it.each([
    ['working', [statusRow({ state: 'working' })]],
    ['permission waiting', [statusRow({ state: 'waiting' })]]
  ])('refuses with sessionBusy when the reused pane is %s', async (_label, rows) => {
    const { runLaunch, launchAgentTerminal } = makeHarness({ rows, foreground: 'agent' })

    await expect(runLaunch()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AutomationDispatchRefusedError &&
        err.failure.errorCode === 'sessionBusy' &&
        err.failure.error === 'Session busy'
    )
    expect(launchAgentTerminal).not.toHaveBeenCalled()
  })

  it('refuses with sessionBusy when an unreported live agent reports a blocked prompt', async () => {
    const { runLaunch, launchAgentTerminal, waitForTerminal } = makeHarness({
      rows: [],
      exactForeground: 'agent',
      tuiIdleSatisfied: false,
      tuiIdleBlockedReason: 'agent-approval-prompt'
    })

    await expect(runLaunch()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AutomationDispatchRefusedError && err.failure.errorCode === 'sessionBusy'
    )
    expect(waitForTerminal).toHaveBeenCalledWith(
      'term-1',
      expect.objectContaining({ condition: 'tui-idle', timeoutMs: 250 })
    )
    expect(launchAgentTerminal).not.toHaveBeenCalled()
  })

  it('opens a fresh tab when the 250 ms unreported tui-idle probe times out without positive busy/blocked evidence', async () => {
    const timedOut = makeHarness({
      agentId: 'aider',
      rows: [],
      exactForeground: 'agent'
    })
    timedOut.waitForTerminal.mockRejectedValueOnce(new Error('timeout'))

    expect((await timedOut.runLaunch()).terminalHandle).toBe('term-fresh')
    expect(timedOut.launchAgentTerminal).toHaveBeenCalledTimes(1)
  })

  it('reuses an unreported pane when exact foreground proves the agent and tui-idle is satisfied', async () => {
    const { runLaunch, launchAgentTerminal } = makeHarness({
      rows: [],
      exactForeground: 'agent',
      tuiIdleSatisfied: true
    })

    const launched = await runLaunch()

    expect(launched.terminalHandle).toBe('term-1')
    expect(deliverPromptMock).toHaveBeenCalledTimes(1)
    expect(launchAgentTerminal).not.toHaveBeenCalled()
  })

  it('opens a fresh tab instead of pasting when a stale busy or unreported pane is back at shell, wrong agent, or unprovable host', async () => {
    const staleBusyShell = makeHarness({
      rows: [statusRow({ state: 'working' })],
      foreground: 'shell'
    })
    expect((await staleBusyShell.runLaunch()).terminalHandle).toBe('term-fresh')
    expect(staleBusyShell.launchAgentTerminal).toHaveBeenCalledTimes(1)

    const unreportedWrongAgent = makeHarness({
      rows: [],
      exactForeground: 'unknown',
      provesAgent: true
    })
    expect((await unreportedWrongAgent.runLaunch()).terminalHandle).toBe('term-fresh')
    expect(unreportedWrongAgent.launchAgentTerminal).toHaveBeenCalledTimes(1)

    const unreportedWindowsHost = makeHarness({
      rows: [],
      exactForeground: 'unknown',
      provesAgent: false
    })
    expect((await unreportedWindowsHost.runLaunch()).terminalHandle).toBe('term-fresh')
    expect(unreportedWindowsHost.waitForTerminal).not.toHaveBeenCalled()
    expect(unreportedWindowsHost.launchAgentTerminal).toHaveBeenCalledTimes(1)
  })

  it('re-probes stale or restoredUnconfirmed busy rows instead of deadlocking on sessionBusy', async () => {
    const restoredIdle = makeHarness({
      rows: [statusRow({ state: 'working', restoredUnconfirmed: true })],
      exactForeground: 'agent',
      tuiIdleSatisfied: true
    })
    expect((await restoredIdle.runLaunch()).terminalHandle).toBe('term-1')
    expect(deliverPromptMock).toHaveBeenCalledTimes(1)

    const staleBusyOnUnprovableHost = makeHarness({
      rows: [statusRow({ state: 'working', receivedAt: 1 })],
      exactForeground: 'unknown',
      provesAgent: false
    })
    expect((await staleBusyOnUnprovableHost.runLaunch()).terminalHandle).toBe('term-fresh')
    expect(staleBusyOnUnprovableHost.launchAgentTerminal).toHaveBeenCalledTimes(1)
  })

  it('opens a fresh tab if the reused pane exits during the unreported tui-idle probe', async () => {
    const harness = makeHarness({ rows: [], exactForeground: 'agent' })
    harness.waitForTerminal.mockImplementationOnce(async () => {
      harness.setLive(false)
      throw new Error('terminal_exited')
    })

    expect((await harness.runLaunch()).terminalHandle).toBe('term-fresh')
    expect(harness.launchAgentTerminal).toHaveBeenCalledTimes(1)
  })

  it('opens a fresh tab for unreported agents without a fast rest signal instead of timing out as busy', async () => {
    const goose = makeHarness({
      agentId: 'goose',
      rows: [],
      exactForeground: 'agent',
      tuiIdleSatisfied: false
    })

    expect((await goose.runLaunch()).terminalHandle).toBe('term-fresh')
    expect(goose.waitForTerminal).not.toHaveBeenCalled()
    expect(goose.launchAgentTerminal).toHaveBeenCalledTimes(1)
  })

  it('refuses with sessionBusy if prompt delivery fails on a still-live agent, or opens fresh if exited', async () => {
    deliverPromptMock.mockResolvedValue(false)
    const stillBusy = makeHarness({
      rows: [statusRow({ state: 'done' })],
      foreground: 'agent'
    })
    await expect(stillBusy.runLaunch()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AutomationDispatchRefusedError && err.failure.errorCode === 'sessionBusy'
    )
    expect(stillBusy.launchAgentTerminal).not.toHaveBeenCalled()

    const exited = makeHarness({
      rows: [statusRow({ state: 'done' })],
      foreground: 'shell'
    })
    expect((await exited.runLaunch()).terminalHandle).toBe('term-fresh')
    expect(exited.launchAgentTerminal).toHaveBeenCalledTimes(1)
  })
})
