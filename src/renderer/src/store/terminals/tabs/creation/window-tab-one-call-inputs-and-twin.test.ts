import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  forgetPaneStartOwnersForTab,
  paneStartOwner,
  resetPaneStartOwnersForTests
} from './pane-start-owner'

const mocks = vi.hoisted(() => {
  const rpcCalls: { target: unknown; method: string; params: unknown }[] = []
  let rpcImpl: (
    target: unknown,
    method: string,
    params: unknown
  ) => Promise<unknown> = async () => ({
    terminal: { ptyId: 'pty-main-1' }
  })
  let onCreateTerminalListener: ((payload: Record<string, unknown>) => void) | null = null
  const appState: { current: Record<string, unknown> } = { current: {} }
  return {
    rpcCalls,
    setRpcImpl: (fn: typeof rpcImpl) => {
      rpcImpl = fn
    },
    callRpc: (target: unknown, method: string, params: unknown) => {
      rpcCalls.push({ target, method, params })
      return rpcImpl(target, method, params)
    },
    setOnCreateTerminal: (fn: typeof onCreateTerminalListener) => {
      onCreateTerminalListener = fn
    },
    getOnCreateTerminal: () => onCreateTerminalListener,
    appState
  }
})

vi.mock('../../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (target: unknown, method: string, params: unknown) =>
    mocks.callRpc(target, method, params)
}))

vi.mock('@/runtime/workspace-layout/frames/layout-frame-terminal-panes', () => ({
  layoutFrameTerminalTab: () => null
}))

vi.mock('@/runtime/workspace-layout/frames/layout-frame-position', () => ({
  afterLayoutFrame: (_seq: number | undefined, cb: () => void) => cb(),
  layoutFramePositionKey: () => 'local'
}))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => mocks.appState.current
  }
}))

vi.mock('@/lib/workspace/activation/workspace-surface-reveal', () => ({
  revealWorkspaceSurface: () => {}
}))

vi.mock('@/lib/workspace/activation/initial-surface/worktree-default-terminal-tabs', () => ({
  applyDefaultTerminalTabs: () => null
}))

vi.mock('@/lib/workspace/activation/initial-surface/worktree-setup-issue-command-queue', () => ({
  queueSetupAndIssueCommands: () => {}
}))

vi.mock('@/lib/workspace/activation/initial-surface/empty-workspace-default-agent-chat', () => ({
  openDefaultAgentChatInEmptyWorkspace: () => null
}))

vi.mock('@/lib/workspace/ownership/workspace-terminal-host-authority', () => ({
  resolveWorkspaceTerminalHostAuthority: () => 'none'
}))

vi.mock('@/store/slices/tabs/split-landing-groups', () => ({
  hasSplitLandingGroup: () => false
}))

import { registerTerminalPresentationIpcBridge } from '@/hooks/ipc-events/terminal/terminal-presentation-ipc-bridge'
import { ensureWorktreeHasInitialTerminal } from '@/lib/workspace/activation/initial-surface/worktree-initial-terminal-seeding'
import {
  recordCreatedTerminalTabInLayoutOwner,
  terminalTabCreateCommand
} from './terminal-tab-create-through-layout-owner'

const WORKTREE_ID = 'repo-1::/tmp/repo-1'
const SUBFOLDER_CWD = '/tmp/repo-1/packages/sub'

function createStoreFixture({ twin = false }: { twin?: boolean } = {}) {
  const closedTabs: { tabId: string; options: unknown }[] = []
  let tabSeq = 0
  const state: Record<string, unknown> = {
    repos: twin
      ? [
          { id: 'repo-1', path: '/tmp/repo-1' },
          {
            id: 'repo-1',
            path: '/tmp/repo-1',
            runtimeOwnerEnvironmentId: 'env-paired',
            hostId: 'runtime:env-paired'
          }
        ]
      : [{ id: 'repo-1', path: '/tmp/repo-1' }],
    worktreesByRepo: {
      'repo-1': twin
        ? [
            { id: WORKTREE_ID, repoId: 'repo-1', path: '/tmp/repo-1' },
            {
              id: WORKTREE_ID,
              repoId: 'repo-1',
              path: '/tmp/repo-1',
              runtimeOwnerEnvironmentId: 'env-paired',
              hostId: 'runtime:env-paired'
            }
          ]
        : [{ id: WORKTREE_ID, repoId: 'repo-1', path: '/tmp/repo-1' }]
    },
    detectedWorktreesByRepo: {},
    folderWorkspaces: [],
    projectGroups: [],
    activeWorktreeId: WORKTREE_ID,
    activeWorkspaceExecutionHostId: null,
    tabsByWorktree: {} as Record<string, unknown[]>,
    unifiedTabsByWorktree: {} as Record<string, unknown[]>,
    terminalLayoutsByTabId: {} as Record<string, unknown>,
    pendingStartupByTabId: {} as Record<string, unknown>,
    pendingInitialCwdByTabId: {} as Record<string, string>,
    pendingWorktreeCreations: {},
    closedTerminalTabTombstonesByWorktree: {},
    settings: {},
    reconcileWorktreeTabModel: () => ({ renderableTabCount: 0 }),
    setActiveTabType: () => {},
    setActiveTab: () => {},
    revealWorktreeInSidebar: () => {},
    setTabCustomTitle: () => {},
    queueTabStartupCommand: (tabId: string, startup: unknown) => {
      ;(state.pendingStartupByTabId as Record<string, unknown>)[tabId] = startup
    },
    queueTabInitialCwd: (tabId: string, cwd: string) => {
      ;(state.pendingInitialCwdByTabId as Record<string, string>)[tabId] = cwd
    },
    clearTabStartupCommand: (tabId: string) => {
      delete (state.pendingStartupByTabId as Record<string, unknown>)[tabId]
    },
    consumeTabStartupCommand: (tabId: string) => {
      const value = (state.pendingStartupByTabId as Record<string, unknown>)[tabId]
      delete (state.pendingStartupByTabId as Record<string, unknown>)[tabId]
      return value
    },
    clearTabInitialCwd: (tabId: string) => {
      delete (state.pendingInitialCwdByTabId as Record<string, string>)[tabId]
    },
    closeTab: (tabId: string, options: unknown) => {
      closedTabs.push({ tabId, options })
      forgetPaneStartOwnersForTab(tabId)
    },
    createTab: (
      worktreeId: string,
      _targetGroupId?: string,
      shellOverride?: string,
      options?: {
        id?: string
        initialLeafId?: string
        startupCwd?: string
        initialCwd?: string
        launchAgent?: string
        pendingStartup?: unknown
        initialPtyId?: string
      }
    ) => {
      tabSeq += 1
      const tabId = options?.id ?? `tab-${tabSeq}`
      const leafId = options?.initialLeafId ?? `00000000-0000-4000-8000-00000000000${tabSeq}`
      const tab = {
        id: tabId,
        worktreeId,
        title: `Terminal ${tabSeq}`,
        defaultTitle: `Terminal ${tabSeq}`,
        createdAt: tabSeq,
        sortOrder: tabSeq,
        customTitle: null,
        color: null,
        ptyId: options?.initialPtyId ?? null,
        ...(shellOverride ? { shellOverride } : {}),
        ...(options?.startupCwd ? { startupCwd: options.startupCwd } : {}),
        ...(options?.launchAgent ? { launchAgent: options.launchAgent } : {})
      }
      const tabs = (state.tabsByWorktree as Record<string, unknown[]>)[worktreeId] ?? []
      ;(state.tabsByWorktree as Record<string, unknown[]>)[worktreeId] = [...tabs, tab]
      ;(state.terminalLayoutsByTabId as Record<string, unknown>)[tabId] = {
        root: { type: 'leaf', leafId },
        ptyIdsByLeafId: options?.initialPtyId ? { [leafId]: options.initialPtyId } : {}
      }
      if (options?.pendingStartup) {
        ;(state.pendingStartupByTabId as Record<string, unknown>)[tabId] = options.pendingStartup
      }
      if (options?.initialCwd) {
        ;(state.pendingInitialCwdByTabId as Record<string, string>)[tabId] = options.initialCwd
      }
      // Mirrors terminal-tab-creation.ts:293-298 synchronously dispatching one-call create inside createTab.
      recordCreatedTerminalTabInLayoutOwner(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture exposes the exact fields read by createTab's layout-owner dispatch.
        state as never,
        terminalTabCreateCommand(state as never, tab as never),
        { tab: tab as never, store: { getState: () => state as never } }
      )
      return tab
    }
  }
  mocks.appState.current = state
  return { state, closedTabs }
}

describe('one-call window tab create: ui:createTerminal, activation initialCwd, and twin-host host_not_owned', () => {
  beforeEach(() => {
    resetPaneStartOwnersForTests()
    mocks.rpcCalls.length = 0
    mocks.setRpcImpl(async () => ({ terminal: { ptyId: 'pty-main-1' } }))
    mocks.setOnCreateTerminal(null)
    vi.stubGlobal('requestAnimationFrame', () => 0)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    vi.stubGlobal('window', {
      api: {
        ui: {
          onLaunchRecipe: () => () => {},
          onCreateTerminal: (listener: (payload: Record<string, unknown>) => void) => {
            mocks.setOnCreateTerminal(listener)
            return () => {}
          },
          replyTerminalCreate: () => {}
        },
        pty: {
          kill: async () => {}
        }
      }
    })
  })

  it('passes ui:createTerminal command and env into main synchronous one-call terminal.create', () => {
    createStoreFixture()
    const unsubs: (() => void)[] = []
    registerTerminalPresentationIpcBridge(unsubs)

    mocks.getOnCreateTerminal()!({
      worktreeId: WORKTREE_ID,
      command: 'echo UI_CREATE_CMD',
      cwd: SUBFOLDER_CWD,
      env: { UI_CREATE_ENV: '1' },
      title: 'Command Tab'
    })

    expect(mocks.rpcCalls).toHaveLength(1)
    expect(mocks.rpcCalls[0]).toMatchObject({
      method: 'terminal.create',
      params: expect.objectContaining({
        windowTab: true,
        cwd: SUBFOLDER_CWD,
        command: 'echo UI_CREATE_CMD',
        env: { UI_CREATE_ENV: '1' }
      })
    })
  })

  it('passes workspace activation initialCwd into main synchronous one-call terminal.create', () => {
    const { state } = createStoreFixture()

    ensureWorktreeHasInitialTerminal(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture implements the store contract read by ensureWorktreeHasInitialTerminal.
      state as never,
      WORKTREE_ID,
      { command: 'echo ACTIVATE_SUBFOLDER' },
      undefined,
      undefined,
      undefined,
      { initialCwd: SUBFOLDER_CWD, reseedEmptiedWorkspace: true }
    )

    expect(mocks.rpcCalls).toHaveLength(1)
    expect(mocks.rpcCalls[0]).toMatchObject({
      method: 'terminal.create',
      params: expect.objectContaining({
        windowTab: true,
        cwd: SUBFOLDER_CWD,
        command: 'echo ACTIVATE_SUBFOLDER'
      })
    })
  })

  it('hands a twin-host host_not_owned create back to the window in one RPC without calling layout.apply', async () => {
    const { state, closedTabs } = createStoreFixture({ twin: true })
    mocks.setRpcImpl(async (_target, method) => {
      if (method === 'terminal.create') {
        throw new Error('host_not_owned')
      }
      return { ok: false, code: 'host_not_owned' }
    })

    const tab = (state.createTab as (...args: unknown[]) => { id: string })(
      WORKTREE_ID,
      undefined,
      undefined,
      {
        id: 'twin-tab-1',
        initialLeafId: '88888888-8888-4888-8888-888888888888',
        launchAgent: 'autohand',
        pendingStartup: {
          command: 'autohand',
          launchAgent: 'autohand',
          draftPrompt: 'TWIN_DRAFT'
        }
      }
    )
    const paneKey = `${tab.id}:88888888-8888-4888-8888-888888888888`

    await vi.waitFor(() => {
      expect(paneStartOwner(paneKey)).toBe('window')
    })

    // One RPC only: terminal.create rejected with host_not_owned; no redundant layout.apply fallback.
    expect(mocks.rpcCalls.map((call) => call.method)).toEqual(['terminal.create'])
    expect(closedTabs).toEqual([])
    expect((state.pendingStartupByTabId as Record<string, unknown>)[tab.id]).toMatchObject({
      draftPrompt: 'TWIN_DRAFT'
    })
  })

  it('does not fall back to layout.apply or hand start to the window when a resolved-local create rejects host_not_owned', async () => {
    const { state, closedTabs } = createStoreFixture({ twin: false })
    mocks.setRpcImpl(async (_target, method) => {
      if (method === 'terminal.create') {
        throw new Error('host_not_owned')
      }
      // Simulates the race where local layout.apply succeeds after terminal.create said host_not_owned.
      return { ok: true, result: { tabId: 'local-race-tab' } }
    })

    const tab = (state.createTab as (...args: unknown[]) => { id: string })(
      WORKTREE_ID,
      undefined,
      undefined,
      {
        id: 'local-race-tab',
        initialLeafId: '99999999-9999-4999-8999-999999999999',
        launchAgent: 'codex',
        pendingStartup: { command: 'codex', launchAgent: 'codex' }
      }
    )
    const paneKey = `${tab.id}:99999999-9999-4999-8999-999999999999`

    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(mocks.rpcCalls.map((call) => call.method)).toEqual(['terminal.create'])
    expect(paneStartOwner(paneKey)).not.toBe('window')
    expect(closedTabs).toEqual([{ tabId: 'local-race-tab', options: { reason: 'cleanup' } }])
  })
})
