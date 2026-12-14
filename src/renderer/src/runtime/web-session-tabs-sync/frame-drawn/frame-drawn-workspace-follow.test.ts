import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { createTestStore } from '../../../store/testing/app-store-test-fixture'
import { mainLayoutFrameSender } from '../../workspace-layout/testing/main-loaded-layout-frames.test-fixture'
import {
  CAPABLE,
  createFakeLayoutStreams,
  createServerHarness,
  ENV,
  HOST_GROUP,
  LEAF_ID,
  NOW,
  SECOND_LEAF_ID,
  senderSnapshot,
  serverLayout,
  serverTerminalTab,
  settle,
  surface,
  WT
} from '../../workspace-layout/server/testing/server-layout-frames.test-fixture'
import { applyWebSessionTabsSnapshotWithContext } from '../snapshots/apply-snapshot'
import { applyWebSessionTabsSnapshots } from '../snapshots/snapshot-api'
import { resetMirroredTerminalHandlesForTests } from '../terminal-handles/mirrored-terminal-handle-index'
import { resetPendingFrameDrawnFollowsForTests } from './frame-drawn-follow-intent'
import {
  isFrameDrawnServerWorkspace,
  setFrameDrawnServerWorkspaces,
  setPureClientServerEnvironment
} from './frame-drawn-server-workspace-set'

const mocks = vi.hoisted(
  (): {
    streams: ReturnType<typeof createFakeLayoutStreams> | null
    owners: Map<string, string>
  } => ({
    streams: null,
    owners: new Map()
  })
)

vi.mock('../../workspace-layout/frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    ...args: Parameters<ReturnType<typeof createFakeLayoutStreams>['subscribe']>
  ) => mocks.streams!.subscribe(...args)
}))
vi.mock('../workspace-selection/mirrored-workspace-owner', () => ({
  mirroredRuntimeEnvironmentIdForWorkspace: (_state: unknown, key: string | null | undefined) =>
    key ? (mocks.owners.get(key) ?? null) : null
}))
vi.mock('./frame-drawn-server-workspaces', () => ({
  resyncMirroredServerWorkspace: async () => {}
}))
vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async () => ({ ok: true })
}))

const HOST_ID = toRuntimeExecutionHostId(ENV)
const WEB_TERMINAL_ID = toWebTerminalSurfaceTabId('host-tab-1')

const chatTab = (sessionId: string, createdAt = NOW): PublishedTab => ({
  id: `agent-session:${sessionId}`,
  kind: 'agent-session',
  entityId: sessionId,
  executionHostId: 'local',
  createdAt,
  customTitle: null,
  color: null,
  isPinned: false,
  isPreview: false,
  agentSessionAgent: 'claude'
})

const splitTerminalTab = (): PublishedTab => ({
  ...serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1', NOW, 'frame-handle-1'),
  terminal: {
    root: {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', leafId: LEAF_ID },
      second: { type: 'leaf', leafId: SECOND_LEAF_ID }
    },
    panes: [
      { leafId: LEAF_ID, ptyId: 'server-pty-1', terminalHandle: 'frame-handle-1' },
      { leafId: SECOND_LEAF_ID, ptyId: 'server-pty-2', terminalHandle: 'frame-handle-2' }
    ],
    defaultTitle: 'host-tab-1'
  }
})

const INITIAL_LAYOUT: PublishedWorkspaceLayout = serverLayout([
  chatTab('sess-1', NOW),
  chatTab('sess-2', NOW + 1),
  splitTerminalTab()
])

const snapshot = (
  activeTabId: string,
  activeTabType: RuntimeMobileSessionTabsResult['activeTabType'],
  snapshotVersion: number,
  opts?: { follow?: boolean; extraChats?: string[] }
): RuntimeMobileSessionTabsResult => ({
  worktree: WT,
  publicationEpoch: 'epoch-1',
  snapshotVersion,
  ...(opts?.follow ? { navigationIntent: 'follow' as const } : {}),
  activeGroupId: HOST_GROUP,
  activeTabId,
  activeTabType,
  tabs: [
    ...['sess-1', 'sess-2', ...(opts?.extraChats ?? [])].map((sessionId) => ({
      type: 'agent-session' as const,
      id: `agent-session:${sessionId}`,
      title: `Chat ${sessionId}`,
      sessionId,
      agent: 'claude' as const,
      isActive: activeTabId === `agent-session:${sessionId}`
    })),
    {
      ...surface('host-tab-1', LEAF_ID, 'frame-handle-1'),
      isActive: activeTabId === `host-tab-1::${LEAF_ID}`
    },
    {
      ...surface('host-tab-1', SECOND_LEAF_ID, 'frame-handle-2'),
      isActive: activeTabId === `host-tab-1::${SECOND_LEAF_ID}`
    }
  ]
})

const activeGroupTabId = (store: ReturnType<typeof createTestStore>, worktreeId = WT) => {
  const s = store.getState()
  return (
    s.groupsByWorktree[worktreeId]?.find((g) => g.id === s.activeGroupIdByWorktree[worktreeId])
      ?.activeTabId ?? null
  )
}

const applySnap = (
  store: ReturnType<typeof createTestStore>,
  snap: RuntimeMobileSessionTabsResult,
  batched = false
) => {
  const patch = batched
    ? applyWebSessionTabsSnapshots(store.getState(), [snap], ENV, NOW + snap.snapshotVersion)
    : applyWebSessionTabsSnapshotWithContext(
        store.getState(),
        snap,
        ENV,
        NOW + snap.snapshotVersion
      )
  store.setState(patch)
}

const stubWindow = (windowKey: string, windowKind: 'main' | 'workspace' | 'tab') =>
  vi.stubGlobal('window', { api: { ownership: { windowKey, windowKind } } })

describe('frame-drawn paired server follow navigation (#68734)', () => {
  const harness = createServerHarness(mocks)

  const resetStreamState = () => {
    harness.uninstallAll()
    setFrameDrawnServerWorkspaces(ENV, new Set())
    setPureClientServerEnvironment(ENV, null)
    resetPendingFrameDrawnFollowsForTests()
  }

  const mountWorkspace = async (
    store: ReturnType<typeof createTestStore>,
    layouts: Record<string, PublishedWorkspaceLayout> = { [WT]: INITIAL_LAYOUT }
  ) => {
    mocks.owners.set(WT, ENV)
    harness.setServers(store, [{ ...CAPABLE, remoteClient: true }])
    harness.install(store)
    const stream = mocks.streams!.openTo(ENV)
    const sender = mainLayoutFrameSender()
    mocks.streams!.send(stream, senderSnapshot(sender, layouts, 1))
    await settle()
    return { stream, sender }
  }

  beforeEach(() => {
    stubWindow('main', 'main')
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    mocks.streams = createFakeLayoutStreams()
    mocks.owners.clear()
    resetStreamState()
    resetMirroredTerminalHandlesForTests()
  })

  afterEach(() => {
    resetStreamState()
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    resetMirroredTerminalHandlesForTests()
    vi.unstubAllGlobals()
  })

  it('moves the owning paired desktop window on explicit follow (clients/all) and ignores ordinary activation', async () => {
    const store = createTestStore()
    store.setState({ activeWorktreeId: WT })
    await mountWorkspace(store)
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(true)
    expect(activeGroupTabId(store)).toBe('agent-session:sess-1')

    // Ordinary activation from another client must not move this desktop.
    applySnap(store, snapshot('agent-session:sess-2', 'agent-session', 2))
    expect(activeGroupTabId(store)).toBe('agent-session:sess-1')

    // Explicit follow moves to chat C2, then to split terminal leaf 2.
    applySnap(store, snapshot('agent-session:sess-2', 'agent-session', 3, { follow: true }))
    expect(activeGroupTabId(store)).toBe('agent-session:sess-2')
    expect(store.getState().activeTabType).toBe('agent-session')

    applySnap(store, snapshot(`host-tab-1::${SECOND_LEAF_ID}`, 'terminal', 4, { follow: true }))
    expect(activeGroupTabId(store)).toBe(WEB_TERMINAL_ID)
    expect(store.getState().activeTabId).toBe(WEB_TERMINAL_ID)
    expect(store.getState().activeTabType).toBe('terminal')
    expect(store.getState().terminalLayoutsByTabId[WEB_TERMINAL_ID]?.activeLeafId).toBe(
      SECOND_LEAF_ID
    )
  })

  it('updates a background workspace on follow without clobbering the currently shown workspace', async () => {
    const store = createTestStore()
    store.setState({
      activeWorktreeId: 'repo::/other-worktree',
      activeTabId: 'local-terminal-1',
      activeTabType: 'terminal'
    })
    await mountWorkspace(store)

    applySnap(store, snapshot('agent-session:sess-2', 'agent-session', 2, { follow: true }), true)
    expect(activeGroupTabId(store, WT)).toBe('agent-session:sess-2')
    expect(store.getState().activeTabTypeByWorktree[WT]).toBe('agent-session')
    expect(store.getState().activeWorktreeId).toBe('repo::/other-worktree')
    expect(store.getState().activeTabId).toBe('local-terminal-1')
    expect(store.getState().activeTabType).toBe('terminal')
  })

  it('moves the popped-out owning window without moving main when a workspace is owned by a secondary window', async () => {
    const ownership = {
      claims: [
        {
          windowKey: 'win-popout',
          claims: [{ kind: 'workspace' as const, hostId: HOST_ID, workspaceKey: WT }]
        }
      ],
      ownerByWorkspace: { [workspaceIdentityOf(HOST_ID, WT)]: 'win-popout' }
    }

    // Main does not own WT: follow must not move main.
    setWindowOwnershipSnapshot(ownership)
    const mainStore = createTestStore()
    const mainOtherWs = 'repo::/main-owned'
    mocks.owners.set(mainOtherWs, ENV)
    await mountWorkspace(mainStore, {
      [mainOtherWs]: { ...serverLayout([chatTab('main-chat', NOW)]), worktreeId: mainOtherWs }
    })
    mainStore.setState({ activeWorktreeId: mainOtherWs })
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(true)

    applySnap(mainStore, snapshot('agent-session:sess-2', 'agent-session', 2, { follow: true }))
    expect(activeGroupTabId(mainStore, mainOtherWs)).toBe('agent-session:main-chat')
    expect(mainStore.getState().groupsByWorktree[WT]).toBeUndefined()

    // Popped-out window owns WT: explicit follow moves it; ordinary activation does not.
    resetStreamState()
    stubWindow('win-popout', 'workspace')
    setWindowOwnershipSnapshot(ownership)
    const popoutStore = createTestStore()
    popoutStore.setState({ activeWorktreeId: WT })
    await mountWorkspace(popoutStore)

    applySnap(popoutStore, snapshot('agent-session:sess-2', 'agent-session', 3, { follow: true }))
    expect(activeGroupTabId(popoutStore, WT)).toBe('agent-session:sess-2')
    applySnap(popoutStore, snapshot('agent-session:sess-1', 'agent-session', 4))
    expect(activeGroupTabId(popoutStore, WT)).toBe('agent-session:sess-2')
  })

  it('honors a follow-before-frame, and cancels it on pane click or close-and-reopen of the same tab id', async () => {
    const store = createTestStore()
    store.setState({ activeWorktreeId: WT })
    const { stream, sender } = await mountWorkspace(store)
    const withChat = (id: string, at: number) =>
      serverLayout([...INITIAL_LAYOUT.tabs, chatTab(id, at)])

    // 1. Follow arrives before the layout frame adding sess-3; frame selects sess-3.
    applySnap(
      store,
      snapshot('agent-session:sess-3', 'agent-session', 2, { follow: true, extraChats: ['sess-3'] })
    )
    expect(activeGroupTabId(store)).toBe('agent-session:sess-1')
    mocks.streams!.send(stream, sender.records(WT, withChat('sess-3', NOW + 2), 2))
    await settle()
    expect(activeGroupTabId(store)).toBe('agent-session:sess-3')

    // 2. Pane click in the workspace cancels a pending follow for sess-4 before its frame arrives.
    applySnap(store, snapshot(`host-tab-1::${LEAF_ID}`, 'terminal', 3, { follow: true }))
    applySnap(
      store,
      snapshot('agent-session:sess-4', 'agent-session', 4, { follow: true, extraChats: ['sess-4'] })
    )
    const currentLayout = store.getState().terminalLayoutsByTabId[WEB_TERMINAL_ID]!
    store
      .getState()
      .setTabLayout(WEB_TERMINAL_ID, { ...currentLayout, activeLeafId: SECOND_LEAF_ID })
    mocks.streams!.send(stream, sender.records(WT, withChat('sess-4', NOW + 3), 3))
    await settle()
    expect(activeGroupTabId(store)).toBe(WEB_TERMINAL_ID)
    expect(store.getState().terminalLayoutsByTabId[WEB_TERMINAL_ID]?.activeLeafId).toBe(
      SECOND_LEAF_ID
    )

    // 3. Closing and reopening the same tab id within the 15s window cancels a pending follow for sess-5.
    store.getState().activateTab('agent-session:sess-1', { worktreeId: WT })
    applySnap(
      store,
      snapshot('agent-session:sess-5', 'agent-session', 5, { follow: true, extraChats: ['sess-5'] })
    )
    store.getState().closeUnifiedTab('agent-session:sess-1')
    mocks.streams!.send(stream, sender.records(WT, INITIAL_LAYOUT, 4))
    await settle()
    store.getState().activateTab('agent-session:sess-1', { worktreeId: WT })
    mocks.streams!.send(stream, sender.records(WT, withChat('sess-5', NOW + 4), 5))
    await settle()
    expect(activeGroupTabId(store)).toBe('agent-session:sess-1')
  })

  it('moves only the tab window holding a split group when a follow targets a tab in that group', async () => {
    const splitGroupId = 'host-group-popped'
    const ownership = {
      claims: [
        {
          windowKey: 'win-tab',
          claims: [
            { kind: 'group' as const, hostId: HOST_ID, workspaceKey: WT, groupId: splitGroupId }
          ]
        }
      ],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityOf(HOST_ID, WT)]: [
          {
            windowKey: 'win-tab',
            tabIds: ['agent-session:sess-2', 'agent-session:sess-3'],
            agentSessionIds: ['sess-2', 'sess-3']
          }
        ]
      }
    }

    setWindowOwnershipSnapshot(ownership)
    const mainStore = createTestStore()
    mainStore.setState({ activeWorktreeId: WT })
    await mountWorkspace(mainStore, { [WT]: serverLayout([chatTab('sess-1', NOW)]) })
    applySnap(
      mainStore,
      snapshot('agent-session:sess-3', 'agent-session', 2, { follow: true, extraChats: ['sess-3'] })
    )
    expect(activeGroupTabId(mainStore)).toBe('agent-session:sess-1')

    resetStreamState()
    stubWindow('win-tab', 'tab')
    setWindowOwnershipSnapshot(ownership)
    const tabStore = createTestStore()
    tabStore.setState({ activeWorktreeId: WT })
    await mountWorkspace(tabStore, {
      [WT]: {
        worktreeId: WT,
        groups: [{ id: splitGroupId, tabIds: ['agent-session:sess-2', 'agent-session:sess-3'] }],
        groupLayout: { type: 'leaf', groupId: splitGroupId },
        tabs: [chatTab('sess-2', NOW), chatTab('sess-3', NOW + 1)],
        editorFiles: [],
        browserTabs: []
      }
    })
    applySnap(
      tabStore,
      snapshot('agent-session:sess-3', 'agent-session', 3, { follow: true, extraChats: ['sess-3'] })
    )
    expect(activeGroupTabId(tabStore)).toBe('agent-session:sess-3')
  })
})
