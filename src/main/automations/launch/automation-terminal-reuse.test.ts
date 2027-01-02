import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { Repo } from '#shared/repository/repo-types'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AutomationRepoRunTarget } from '../ownership/run-target-resolution'
import { createAutomationLaunchGate } from './automation-launch-gate'
import { launchAutomationTerminalAgent } from './automation-terminal-launch'

type DeliverArgs = { assertBeforePromptWrite?: () => void }
const deliverPromptMock = vi.fn<(args: DeliverArgs) => Promise<boolean>>()
const codexPaneAccounts = new Map<string, string>()

vi.mock('../../codex/configuration/homes/codex-pane-account-registry', () => ({
  readCodexPaneAccount: async (ptyId: string) => {
    const accountId = codexPaneAccounts.get(ptyId)
    return accountId === undefined ? undefined : { selectionKey: 'host', accountId }
  }
}))

vi.mock('../../runtime/rpc/methods/agent-launch/agent-launch-terminal-prompt', () => ({
  deliverTerminalAgentLaunchPrompt: (args: DeliverArgs) => deliverPromptMock(args)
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
  automationWorkspaceId?: string
  liveWorktreeId?: string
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
    parts: {
      records: {
        getTerminalHandleForPaneKey: () => (live ? 'term-1' : null),
        getTerminalPtyIdForHandle: () => (live ? 'pty-1' : null),
        getTerminalWorktreeIdForHandle: () => options.liveWorktreeId ?? 'r1::wt1'
      },
      host: {
        requireStore: () => ({ getSettings: () => ({ activeCodexManagedAccountId: 'account-b' }) })
      },
      catalog: {
        resolveManagedTerminalWorkspaceTarget: async () => ({
          scope: { folderWorkspace: null },
          managedWorktree: {
            id: 'r1::wt1',
            repoId: 'r1',
            path: repo.path,
            hostId: 'local',
            displayName: 'wt1'
          }
        })
      },
      agents: {
        getAgentStatusRowsForPane: () => options.rows ?? [],
        readLaunchedAgentForeground: vi.fn(async () => options.foreground ?? 'agent'),
        readCommandMarkForeground: vi.fn(async () => options.exactForeground ?? 'agent'),
        launchedAgentHostProvesAgent: () => options.provesAgent ?? true
      },
      input: { waitForTerminal },
      launches: {
        launchAgentTerminal,
        getPtyExecutionHostMetadata: () => ({ executionHostId: 'local' })
      },
      ptyHost: { getPtyLivenessVerdict: () => ({ status: live ? 'live' : 'exited' }) },
      startupPrompts: { deliverStartupFollowup: vi.fn(async () => true) }
    }
  }

  const gate = createAutomationLaunchGate(() => true)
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
        workspaceId: options.automationWorkspaceId ?? 'r1::wt1',
        reuseSession: true
      } as unknown as Automation,
      run: { id: 'run-2', title: 'Nightly', scheduledFor: 0, trigger: 'scheduled' },
      target,
      runs: options.runs ?? [previousRun()],
      gate
    })

  return {
    gate,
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
  it('counts an idle session as used only once its prompt is being typed', async () => {
    const gone = makeHarness({ rows: [statusRow({})] })
    deliverPromptMock.mockImplementationOnce(async () => {
      gone.setLive(false)
      return false
    })
    expect((await gone.runLaunch()).terminalHandle).toBe('term-fresh')
    expect(gone.gate.begun()).toBe(false)

    const typed = makeHarness({ rows: [statusRow({})] })
    deliverPromptMock.mockImplementationOnce(async (args) => {
      args.assertBeforePromptWrite?.()
      return true
    })
    expect((await typed.runLaunch()).terminalHandle).toBe('term-1')
    expect(typed.gate.begun()).toBe(true)
  })

  it('reuses a live terminal when only Windows drive path separators differ', async () => {
    const sameCheckout = makeHarness({
      automationWorkspaceId: 'r1::C:\\app',
      liveWorktreeId: 'r1::C:/app',
      rows: [statusRow({})],
      runs: [previousRun({ workspaceId: 'r1::C:/app' })]
    })
    expect((await sameCheckout.runLaunch()).terminalHandle).toBe('term-1')
    expect(sameCheckout.launchAgentTerminal).not.toHaveBeenCalled()

    const otherCheckout = makeHarness({
      automationWorkspaceId: 'r1::C:\\app',
      liveWorktreeId: 'r1::C:/other',
      rows: [statusRow({})],
      runs: [previousRun({ workspaceId: 'r1::C:/app' })]
    })
    expect((await otherCheckout.runLaunch()).terminalHandle).toBe('term-fresh')
  })
})
