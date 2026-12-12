import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { attachRuntimeWorktreeAgentRows } from './runtime-worktree-agent-rows'
import { applyRuntimeWorktreePsSessionActivity } from './runtime-worktree-ps-activity'
import { collectRuntimeWorktreePtyAgentSources } from './runtime-worktree-pty-agent-sources'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { TERMINAL_LIFECYCLE_METHODS } from '../../rpc/methods/terminal/terminal-lifecycle-methods'
import { bindTerminalToCallingWorker } from '../../orchestration/workers/lifecycle/worker-created-terminal-owner'

vi.mock('../../orchestration/workers/lifecycle/worker-created-terminal-owner', () => ({
  bindTerminalToCallingWorker: vi.fn()
}))

const WORKTREE_ID = 'repo-1::/workspace/demo'

function makeSummary(): RuntimeWorktreePsSummary {
  return {
    worktreeId: WORKTREE_ID,
    workspaceKind: 'git',
    repoId: 'repo-1',
    repo: 'demo',
    path: '/workspace/demo',
    branch: 'refs/heads/main',
    isArchived: false,
    isMainWorktree: true,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: 'main',
    workspaceStatus: 'in-progress',
    sortOrder: 0,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    comment: '',
    isPinned: false,
    isActive: false,
    unread: false,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    lastOutputAt: null,
    preview: '',
    status: 'inactive',
    agents: []
  }
}

function makePtyRecord(
  ptyId: string,
  paneKey: string,
  cliCreated?: true
): RuntimePtyWorktreeRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session activity reads only connected, ptyId, spawnPaneKey, and cliCreated from each record.
  return {
    ptyId,
    worktreeId: WORKTREE_ID,
    connectionId: null,
    connected: true,
    spawnPaneKey: paneKey,
    ...(cliCreated ? { cliCreated: true as const } : {})
  } as RuntimePtyWorktreeRecord
}

function makeHookRow(
  overrides: Partial<AgentStatusIpcPayload> & { paneKey: string }
): AgentStatusIpcPayload {
  const now = Date.now()
  return {
    worktreeId: WORKTREE_ID,
    connectionId: null,
    state: 'working',
    agentType: 'antigravity',
    prompt: 'Run verification task',
    stateStartedAt: now,
    receivedAt: now,
    ...overrides
  }
}

describe('worktree.ps agent row cliCreated provenance', () => {
  it('propagates cliCreated only for agent rows backed by a CLI-created live PTY', () => {
    const cliPaneKey = 'tab-cli:leaf-1'
    const manualPaneKey = 'tab-manual:leaf-2'
    const chatPaneKey = 'structured-agent-session-sess-1:leaf-3'

    const ptysById = new Map<string, RuntimePtyWorktreeRecord>([
      ['pty-cli', makePtyRecord('pty-cli', cliPaneKey, true)],
      ['pty-manual', makePtyRecord('pty-manual', manualPaneKey)]
    ])
    const handlesByPtyId = new Map<string, readonly string[]>([
      ['pty-cli', ['term_cli_1']],
      ['pty-manual', ['term_manual_1']]
    ])
    const paneKeyByPtyId = new Map<string, string>([
      ['pty-cli', cliPaneKey],
      ['pty-manual', manualPaneKey]
    ])
    const summary = makeSummary()
    const summaries = new Map([[WORKTREE_ID, summary]])

    const { mirroredWorktreeIdByTabId, connectedPtyEvidence } =
      applyRuntimeWorktreePsSessionActivity({
        store: null,
        summaries,
        repoById: new Map(),
        ptysById,
        tabs: new Map(),
        paneOf: (pty) => {
          const paneKey = paneKeyByPtyId.get(pty.ptyId) ?? null
          const tabId = paneKey ? paneKey.split(':')[0] : null
          return { tabId, paneKey, recordedAtGraphSequence: 0 }
        },
        getTerminalHandlesForPty: (ptyId) => handlesByPtyId.get(ptyId) ?? [],
        getSummary: (id) => summaries.get(id) ?? null
      })

    const hookSnapshots: AgentStatusIpcPayload[] = [
      makeHookRow({ paneKey: cliPaneKey, tabId: 'tab-cli', terminalHandle: 'term_cli_1' }),
      makeHookRow({ paneKey: manualPaneKey, tabId: 'tab-manual', terminalHandle: 'term_manual_1' }),
      makeHookRow({
        paneKey: chatPaneKey,
        tabId: 'structured-agent-session-sess-1',
        structuredHost: 'owned'
      })
    ]

    const sources = collectRuntimeWorktreePtyAgentSources({
      hookSnapshots,
      mirroredWorktreeIdByTabId,
      connectedPtyEvidence
    })
    const rowSources = new Map(sources.map((source) => [source.paneKey, source]))

    attachRuntimeWorktreeAgentRows({
      summaries,
      rowSources,
      terminalTitleEvidenceByRow: new Map(),
      orchestrationByPaneKey: null,
      getSummary: (id) => summaries.get(id) ?? null
    })

    const byPaneKey = new Map(summary.agents.map((row) => [row.paneKey, row]))
    expect(byPaneKey.get(cliPaneKey)?.cliCreated).toBe(true)
    expect(byPaneKey.get(manualPaneKey)?.cliCreated).toBeUndefined()
    expect(byPaneKey.get(chatPaneKey)?.cliCreated).toBeUndefined()
  })

  it('marks newly created terminals cliCreated only for local-cli non-reattach callers', async () => {
    let reattach = false
    const createTerminal = vi.fn(async () => ({
      handle: 'term_new',
      tabId: 'tab-new',
      paneKey: 'tab-new:leaf-new',
      ptyId: 'pty-new',
      worktreeId: WORKTREE_ID,
      title: 'Worker',
      surface: 'visible' as const,
      ...(reattach ? { isReattach: true as const } : {})
    }))
    const markTerminalCliCreated = vi.fn()
    const runtime = new OrcaRuntimeService(partialRuntimeStore())
    Object.assign(runtime, {
      tabListHolderOf: async () => undefined,
      dedupeTerminalCreate: async (
        _clientKey: string,
        selector: string | undefined,
        _mutationId: string | undefined,
        _reconcile: boolean,
        create: (canonical: string | undefined) => Promise<unknown>
      ) => create(selector),
      createTerminal,
      markTerminalCliCreated,
      getExistingOrchestrationDb: () => null
    })

    const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_LIFECYCLE_METHODS })

    const cliReply = await dispatcher.dispatch(
      {
        id: 'create-cli',
        authToken: 'local',
        method: 'terminal.create',
        params: { worktree: `id:${WORKTREE_ID}`, title: 'CLI Worker' }
      },
      { caller: { kind: 'local-cli' } }
    )
    expect(cliReply.ok).toBe(true)
    expect(markTerminalCliCreated).toHaveBeenCalledTimes(1)
    expect(markTerminalCliCreated).toHaveBeenCalledWith('term_new')

    // Reattaching an existing terminal via local-cli must not mark it cliCreated.
    reattach = true
    const reattachReply = await dispatcher.dispatch(
      {
        id: 'create-cli-reattach',
        authToken: 'local',
        method: 'terminal.create',
        params: { worktree: `id:${WORKTREE_ID}`, title: 'Reattached' }
      },
      { caller: { kind: 'local-cli' } }
    )
    expect(reattachReply.ok).toBe(true)
    expect(markTerminalCliCreated).toHaveBeenCalledTimes(1)

    // Desktop callers must not mark terminals cliCreated.
    reattach = false
    const desktopReply = await dispatcher.dispatch(
      {
        id: 'create-desktop',
        authToken: 'local',
        method: 'terminal.create',
        params: { worktree: `id:${WORKTREE_ID}`, title: 'Manual Tab' }
      },
      { caller: { kind: 'desktop' } }
    )
    expect(desktopReply.ok).toBe(true)
    expect(markTerminalCliCreated).toHaveBeenCalledTimes(1)
  })

  it('does not mark a reconciled existing PTY cliCreated, and still binds it', async () => {
    const markTerminalCliCreated = vi.fn()
    const runtime = new OrcaRuntimeService(partialRuntimeStore())
    Object.assign(runtime, {
      tabListHolderOf: async () => undefined,
      dedupeTerminalCreate: async () => ({
        handle: 'term_adopted',
        ptyId: 'pty-adopted',
        worktreeId: WORKTREE_ID,
        title: 'Adopted',
        surface: 'background' as const,
        reconciledExisting: true as const
      }),
      createTerminal: vi.fn(),
      markTerminalCliCreated,
      getExistingOrchestrationDb: () => null
    })

    const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_LIFECYCLE_METHODS })
    const reply = await dispatcher.dispatch(
      {
        id: 'create-cli-adopted',
        authToken: 'local',
        method: 'terminal.create',
        params: {
          worktree: `id:${WORKTREE_ID}`,
          title: 'Adopted',
          reconcileExisting: true,
          clientMutationId: 'mutation-adopted'
        }
      },
      { caller: { kind: 'local-cli' } }
    )

    expect(reply.ok).toBe(true)
    expect(markTerminalCliCreated).not.toHaveBeenCalled()
    expect(bindTerminalToCallingWorker).toHaveBeenCalledWith(
      runtime,
      expect.objectContaining({ caller: { kind: 'local-cli' } }),
      'term_adopted',
      false
    )
    if (!reply.ok) {
      return
    }
    expect(reply.result.terminal).not.toHaveProperty('reconciledExisting')
    expect(reply.result.terminal.handle).toBe('term_adopted')
  })
})
