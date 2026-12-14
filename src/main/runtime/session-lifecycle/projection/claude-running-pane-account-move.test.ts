import { describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeWithClaudeRunningPaneAccountMove } from './claude-running-pane-account-move'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { ClaudeHostFolders } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { AgentPaneRestartResult } from './restart-agent-pane-types'
import { TerminalRunFactsRegister } from '../../terminal/lifecycle/terminal-run-facts'

const hostState: ClaudeHostFolders = {
  accounts: [
    {
      id: 'acct-a',
      displayName: 'Account A',
      email: 'a@example.com',
      home: '/tmp/claude-a',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    },
    {
      id: 'acct-b',
      displayName: 'Account B',
      email: 'b@example.com',
      home: '/tmp/claude-b',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    },
    {
      id: 'acct-c',
      displayName: 'Account C',
      email: 'c@example.com',
      home: '/tmp/claude-c',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }
  ]
}

function hookRow(
  paneKey: string,
  sessionId: string,
  transcriptPath: string,
  overrides: Partial<AgentStatusIpcPayload> = {}
): AgentStatusIpcPayload {
  return {
    paneKey,
    connectionId: null,
    state: 'done',
    prompt: 'hello',
    agentType: 'claude',
    terminalHandle: `handle:${paneKey}`,
    providerSession: { key: 'session_id', id: sessionId, transcriptPath },
    receivedAt: 5000,
    stateStartedAt: 5000,
    turnStartedAt: 2000,
    observation: {
      origin: 'hook',
      authorityId: 'auth-1',
      incarnation: 1,
      revision: 1,
      observedAt: 5000,
      kind: 'transition'
    },
    ...overrides
  }
}

function makePty(ptyId: string): RuntimePtyWorktreeRecord {
  return {
    ptyId,
    worktreeId: 'wt-1',
    connectionId: null,
    isWsl: false,
    connected: true,
    incarnationId: `inc:${ptyId}`,
    launchAgent: 'claude',
    foregroundAgent: 'claude'
  } as unknown as RuntimePtyWorktreeRecord
}

function createHarness(options: {
  authoritativeWindowId?: number
  activeAccountId?: string | null
  policy?: 'ask' | 'restart' | 'keep'
  panes: {
    ptyId: string
    paneKey: string
    row?: AgentStatusIpcPayload
    phase?: AgentPhase
  }[]
  restartImpl?: (
    ptyId: string,
    session: { alreadyAtRest?: boolean },
    stillCurrent: () => boolean | Promise<boolean>,
    beforeStop?: (current: RuntimePtyWorktreeRecord) => boolean
  ) => Promise<AgentPaneRestartResult>
}) {
  const ptysById = new Map<string, RuntimePtyWorktreeRecord>()
  const paneKeyByPtyId = new Map<string, string>()
  const handleByPtyId = new Map<string, string>()
  const rowsByPaneKey = new Map<string, AgentStatusIpcPayload[]>()
  const phaseByPaneKey = new Map<string, AgentPhase>()
  const terminalRunFacts = new TerminalRunFactsRegister()

  for (const pane of options.panes) {
    const pty = makePty(pane.ptyId)
    ptysById.set(pane.ptyId, pty)
    paneKeyByPtyId.set(pane.ptyId, pane.paneKey)
    handleByPtyId.set(pane.ptyId, `handle:${pane.paneKey}`)
    rowsByPaneKey.set(pane.paneKey, pane.row ? [pane.row] : [])
    phaseByPaneKey.set(pane.paneKey, pane.phase ?? 'done')
  }

  let activeAccountId: string | null = options.activeAccountId ?? 'acct-b'
  let policy: 'ask' | 'restart' | 'keep' = options.policy ?? 'ask'
  const restartedCalls: { ptyId: string; alreadyAtRest?: boolean; beforeStopOk?: boolean }[] = []

  const harness = Object.create(
    OrcaRuntimeWithClaudeRunningPaneAccountMove.prototype
  ) as OrcaRuntimeWithClaudeRunningPaneAccountMove

  Object.assign(harness, {
    claudePanePlans: Promise.resolve(),
    claudePaneRestarts: Promise.resolve(),
    restartingClaudePanes: new Set<string>(),
    restartedClaudePanes: new Map(),
    claudeSelectionEpoch: 0,
    askedClaudeMove: undefined,
    claudeHostSwitches: 0,
    authoritativeWindowId: options.authoritativeWindowId ?? 1,
    ptysById,
    handleByPtyId,
    terminalRunFacts,
    headlessTerminals: new Map(),
    mainDaemonAttachments: { isKnownUnattachedLocal: () => false },
    terminalViewSubscribers: { isShownRemotely: () => false },
    claudeAgentTeams: { holdsHandle: () => false },
    ptyController: {
      getForegroundProcess: vi.fn(async () => 'claude')
    },
    accounts: {
      getClaudeAccountsSnapshot: () => ({ ...hostState, activeAccountId })
    },
    store: {
      getSettings: () => ({
        claudeAccountSwitchRunningSessions: policy,
        claudeManagedAccounts: []
      })
    },
    agentTransitions: {
      subscribe: () => () => {},
      phaseOf: (paneKey: string) => phaseByPaneKey.get(paneKey) ?? 'rest'
    },
    getDriver: () => ({ kind: 'desktop' }),
    getOrchestrationDbIfAvailable: () => null,
    getAgentStatusRowsForPane: (paneKey: string) => rowsByPaneKey.get(paneKey) ?? [],
    paneOfPty: (pty: RuntimePtyWorktreeRecord) => ({
      paneKey: paneKeyByPtyId.get(pty.ptyId) ?? null,
      tabId: 'tab-1'
    }),
    getWorkspaceSessionForWorktree: () => undefined,
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: vi.fn(
      async (
        ptyId: string,
        session: { alreadyAtRest?: boolean },
        stillCurrent: () => boolean | Promise<boolean>,
        beforeStop?: (current: RuntimePtyWorktreeRecord) => boolean
      ): Promise<AgentPaneRestartResult> => {
        if (options.restartImpl) {
          return options.restartImpl(ptyId, session, stillCurrent, beforeStop)
        }
        const okStill = await stillCurrent()
        if (!okStill) {
          return { ok: false, reason: 'busy' }
        }
        const current = ptysById.get(ptyId)!
        const beforeStopOk = beforeStop ? beforeStop(current) : true
        restartedCalls.push({ ptyId, alreadyAtRest: session.alreadyAtRest, beforeStopOk })
        if (!beforeStopOk) {
          return { ok: false, reason: 'busy' }
        }
        return { ok: true, ptyId: `${ptyId}-next` }
      }
    )
  })

  return {
    harness,
    waitRestarts: () => Reflect.get(harness, 'claudePaneRestarts') as Promise<unknown>,
    restartedCalls,
    terminalRunFacts,
    setActiveAccountId: (next: string | null) => {
      activeAccountId = next
    },
    setPolicy: (next: 'ask' | 'restart' | 'keep') => {
      policy = next
    }
  }
}

describe('OrcaRuntimeWithClaudeRunningPaneAccountMove (PR 1 unheld desktop Ask)', () => {
  const switchAToB = {
    target: { runtime: 'host' as const },
    before: { state: hostState, accountId: 'acct-a' },
    after: { state: hostState, accountId: 'acct-b' },
    runningSessions: 'ask' as const
  }

  it('auto-restarts verified-idle unheld desktop panes on outgoing account, holds busy ones, and leaves other accounts alone', async () => {
    const { harness, waitRestarts, restartedCalls } = createHarness({
      panes: [
        {
          ptyId: 'pty-idle-a',
          paneKey: 'tab-1:leaf-idle',
          row: hookRow('tab-1:leaf-idle', 'sess-idle', '/tmp/claude-a/projects/ws/idle.jsonl')
        },
        {
          ptyId: 'pty-busy-a',
          paneKey: 'tab-1:leaf-busy',
          row: hookRow('tab-1:leaf-busy', 'sess-busy', '/tmp/claude-a/projects/ws/busy.jsonl', {
            state: 'working'
          }),
          phase: 'working'
        },
        {
          ptyId: 'pty-idle-c',
          paneKey: 'tab-1:leaf-c',
          row: hookRow('tab-1:leaf-c', 'sess-c', '/tmp/claude-c/projects/ws/c.jsonl')
        }
      ]
    })

    const summary = await harness.moveRunningClaudePanes(switchAToB)
    await waitRestarts()

    expect(summary).toEqual({ restarting: 1, notMoved: 1, canRestart: 1, askId: '1' })
    expect(restartedCalls).toEqual([
      { ptyId: 'pty-idle-a', alreadyAtRest: true, beforeStopOk: true }
    ])
  })

  it('keeps headless hosts from auto-restarting idle panes under Ask', async () => {
    const { harness, waitRestarts, restartedCalls } = createHarness({
      authoritativeWindowId: HEADLESS_RUNTIME_WINDOW_ID,
      panes: [
        {
          ptyId: 'pty-idle-a',
          paneKey: 'tab-1:leaf-idle',
          row: hookRow('tab-1:leaf-idle', 'sess-idle', '/tmp/claude-a/projects/ws/idle.jsonl')
        }
      ]
    })

    const summary = await harness.moveRunningClaudePanes(switchAToB)
    await waitRestarts()

    expect(summary).toEqual({ restarting: 0, notMoved: 1, canRestart: 1, askId: '1' })
    expect(restartedCalls).toEqual([])
  })

  it('aborts an Ask auto-restart synchronously in beforeStop if user types before stop', async () => {
    let stopped = false
    const { harness, waitRestarts, terminalRunFacts } = createHarness({
      panes: [
        {
          ptyId: 'pty-idle-a',
          paneKey: 'tab-1:leaf-idle',
          row: hookRow('tab-1:leaf-idle', 'sess-idle', '/tmp/claude-a/projects/ws/idle.jsonl')
        }
      ],
      restartImpl: async (ptyId, _session, stillCurrent, beforeStop) => {
        expect(await stillCurrent()).toBe(true)
        // User types right after async checks complete, immediately before PTY stop.
        terminalRunFacts.recordInput(ptyId, 'driving', 'draft text', 6000)
        const current = makePty(ptyId)
        const allowed = beforeStop ? beforeStop(current) : true
        if (!allowed) {
          return { ok: false, reason: 'busy' }
        }
        stopped = true
        return { ok: true, ptyId: `${ptyId}-next` }
      }
    })

    const summary = await harness.moveRunningClaudePanes(switchAToB)
    await waitRestarts()

    expect(summary).toEqual({ restarting: 1, notMoved: 0 })
    expect(stopped).toBe(false)
  })
})
