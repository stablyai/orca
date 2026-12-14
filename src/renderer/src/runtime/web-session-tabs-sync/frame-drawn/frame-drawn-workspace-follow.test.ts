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

type FollowMocks = {
  streams: ReturnType<typeof createFakeLayoutStreams> | null
  owners: Map<string, string>
}

const mocks = vi.hoisted((): FollowMocks => ({
  streams: null,
  owners: new Map()
}))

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

function chatTab(sessionId: string, createdAt = NOW): PublishedTab {
  return {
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
  }
}

function splitTerminalTab(hostTabId: string): PublishedTab {
  return {
    ...serverTerminalTab(hostTabId, LEAF_ID, 'server-pty-1', NOW, 'frame-handle-1'),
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
      defaultTitle: hostTabId
    }
  }
}

function chatAndTerminalSnapshot(args: {
  activeTabId: string
  activeTabType: RuntimeMobileSessionTabsResult['activeTabType']
  navigationIntent?: 'follow'
  snapshotVersion: number
  extraChatSessionIds?: string[]
}): RuntimeMobileSessionTabsResult {
  const chats = ['sess-1', 'sess-2', ...(args.extraChatSessionIds ?? [])].map((sessionId) => ({
    type: 'agent-session' as const,
    id: `agent-session:${sessionId}`,
    title: `Chat ${sessionId}`,
    sessionId,
    agent: 'claude' as const,
    isActive: args.activeTabId === `agent-session:${sessionId}`
  }))
  const terminals = [
    {
      ...surface('host-tab-1', LEAF_ID, 'frame-handle-1'),
      isActive: args.activeTabId === `host-tab-1::${LEAF_ID}`
    },
    {
      ...surface('host-tab-1', SECOND_LEAF_ID, 'frame-handle-2'),
      isActive: args.activeTabId === `host-tab-1::${SECOND_LEAF_ID}`
    }
  ]
  return {
    worktree: WT,
    publicationEpoch: 'epoch-1',
    snapshotVersion: args.snapshotVersion,
    ...(args.navigationIntent ? { navigationIntent: args.navigationIntent } : {}),
    activeGroupId: HOST_GROUP,
    activeTabId: args.activeTabId,
    activeTabType: args.activeTabType,
    tabs: [...chats, ...terminals]
  }
}

function activeGroupTabId(
  store: ReturnType<typeof createTestStore>,
  worktreeId = WT
): string | null {
  const state = store.getState()
  const activeGroupId = state.activeGroupIdByWorktree[worktreeId]
  return (
    state.groupsByWorktree[worktreeId]?.find((group) => group.id === activeGroupId)?.activeTabId ??
    null
  )
}

function stubWindowOwnership(windowKey: string, windowKind: 'main' | 'workspace' | 'tab'): void {
  vi.stubGlobal('window', {
    api: {
      ownership: { windowKey, windowKind }
    }
  })
}

describe('frame-drawn paired server follow navigation (#68734)', () => {
  const harness = createServerHarness(mocks)
  const INITIAL_LAYOUT: PublishedWorkspaceLayout = serverLayout([
    chatTab('sess-1', NOW),
    chatTab('sess-2', NOW + 1),
    splitTerminalTab('host-tab-1')
  ])

  beforeEach(() => {
    stubWindowOwnership('main', 'main')
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    mocks.streams = createFakeLayoutStreams()
    mocks.owners.clear()
    setFrameDrawnServerWorkspaces(ENV, new Set())
    setPureClientServerEnvironment(ENV, null)
    resetMirroredTerminalHandlesForTests()
    resetPendingFrameDrawnFollowsForTests()
  })

  afterEach(() => {
    harness.uninstallAll()
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    setFrameDrawnServerWorkspaces(ENV, new Set())
    setPureClientServerEnvironment(ENV, null)
    resetMirroredTerminalHandlesForTests()
    resetPendingFrameDrawnFollowsForTests()
    vi.unstubAllGlobals()
  })

  async function mountFrameDrawnWorkspace(
    store: ReturnType<typeof createTestStore>,
    layouts: Record<string, PublishedWorkspaceLayout> = { [WT]: INITIAL_LAYOUT }
  ) {
    mocks.owners.set(WT, ENV)
    harness.setServers(store, [{ ...CAPABLE, remoteClient: true }])
    harness.install(store)
    const stream = mocks.streams!.openTo(ENV)
    const sender = mainLayoutFrameSender()
    mocks.streams!.send(stream, senderSnapshot(sender, layouts, 1))
    await settle()
    return { stream, sender }
  }

  it('moves the owning paired desktop window on explicit follow (clients/all) and ignores ordinary activation', async () => {
    const store = createTestStore()
    store.setState({ activeWorktreeId: WT })
    await mountFrameDrawnWorkspace(store)

    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(true)
    expect(activeGroupTabId(store)).toBe('agent-session:sess-1')
    expect(store.getState().activeTabType).toBe('agent-session')

    // Ordinary activation from another client (no navigationIntent) must not move this desktop.
    const ordinaryPatch = applyWebSessionTabsSnapshotWithContext(
      store.getState(),
      chatAndTerminalSnapshot({
        activeTabId: 'agent-session:sess-2',
        activeTabType: 'agent-session',
        snapshotVersion: 2
      }),
      ENV,
      NOW + 10
    )
    store.setState(ordinaryPatch)
    expect(activeGroupTabId(store)).toBe('agent-session:sess-1')

    // Explicit follow (navigation: "clients" / "all") moves this owning paired desktop window to chat C2.
    const followChatPatch = applyWebSessionTabsSnapshotWithContext(
      store.getState(),
      chatAndTerminalSnapshot({
        activeTabId: 'agent-session:sess-2',
        activeTabType: 'agent-session',
        navigationIntent: 'follow',
        snapshotVersion: 3
      }),
      ENV,
      NOW + 20
    )
    store.setState(followChatPatch)
    expect(activeGroupTabId(store)).toBe('agent-session:sess-2')
    expect(store.getState().activeTabType).toBe('agent-session')
    expect(store.getState().activeTabTypeByWorktree[WT]).toBe('agent-session')

    // Explicit follow to a split terminal pane switches to that terminal tab and focuses that leaf.
    const followTerminalPatch = applyWebSessionTabsSnapshotWithContext(
      store.getState(),
      chatAndTerminalSnapshot({
        activeTabId: `host-tab-1::${SECOND_LEAF_ID}`,
        activeTabType: 'terminal',
        navigationIntent: 'follow',
        snapshotVersion: 4
      }),
      ENV,
      NOW + 30
    )
    store.setState(followTerminalPatch)
    const webTerminalId = toWebTerminalSurfaceTabId('host-tab-1')
    expect(activeGroupTabId(store)).toBe(webTerminalId)
    expect(store.getState().activeTabId).toBe(webTerminalId)
    expect(store.getState().activeTabType).toBe('terminal')
    expect(store.getState().terminalLayoutsByTabId[webTerminalId]?.activeLeafId).toBe(
      SECOND_LEAF_ID
    )
  })

  it('updates a background workspace on follow without clobbering the currently shown workspace', async () => {
    const otherWs = 'repo::/other-worktree'
    const store = createTestStore()
    store.setState({
      activeWorktreeId: otherWs,
      activeTabId: 'local-terminal-1',
      activeTabType: 'terminal'
    })
    await mountFrameDrawnWorkspace(store)
    expect(activeGroupTabId(store, WT)).toBe('agent-session:sess-1')

    const followPatch = applyWebSessionTabsSnapshots(
      store.getState(),
      [
        chatAndTerminalSnapshot({
          activeTabId: 'agent-session:sess-2',
          activeTabType: 'agent-session',
          navigationIntent: 'follow',
          snapshotVersion: 2
        })
      ],
      ENV,
      NOW + 10
    )
    store.setState(followPatch)

    expect(activeGroupTabId(store, WT)).toBe('agent-session:sess-2')
    expect(store.getState().activeTabTypeByWorktree[WT]).toBe('agent-session')
    // Global selection stays on the currently visible workspace.
    expect(store.getState().activeWorktreeId).toBe(otherWs)
    expect(store.getState().activeTabId).toBe('local-terminal-1')
    expect(store.getState().activeTabType).toBe('terminal')
  })

  it('moves the popped-out owning window without moving main when a workspace is owned by a secondary window', async () => {
    const wsIdentity = workspaceIdentityOf(toRuntimeExecutionHostId(ENV), WT)
    const ownership = {
      claims: [
        {
          windowKey: 'win-popout',
          claims: [
            {
              kind: 'workspace' as const,
              hostId: toRuntimeExecutionHostId(ENV),
              workspaceKey: WT
            }
          ]
        }
      ],
      ownerByWorkspace: { [wsIdentity]: 'win-popout' }
    }

    // 1. Main window does not own WT: its layout stream omits WT and follow must not move main.
    stubWindowOwnership('main', 'main')
    setWindowOwnershipSnapshot(ownership)
    const mainStore = createTestStore()
    const mainOtherWs = 'repo::/main-owned'
    mocks.owners.set(mainOtherWs, ENV)
    await mountFrameDrawnWorkspace(mainStore, {
      [mainOtherWs]: {
        ...serverLayout([chatTab('main-chat', NOW)]),
        worktreeId: mainOtherWs
      }
    })
    mainStore.setState({ activeWorktreeId: mainOtherWs })
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(true)

    const mainFollowPatch = applyWebSessionTabsSnapshotWithContext(
      mainStore.getState(),
      chatAndTerminalSnapshot({
        activeTabId: 'agent-session:sess-2',
        activeTabType: 'agent-session',
        navigationIntent: 'follow',
        snapshotVersion: 2
      }),
      ENV,
      NOW + 10
    )
    mainStore.setState(mainFollowPatch)
    expect(activeGroupTabId(mainStore, mainOtherWs)).toBe('agent-session:main-chat')
    expect(mainStore.getState().groupsByWorktree[WT]).toBeUndefined()

    // Reset module-level stream state between simulated windows in the same test process.
    harness.uninstallAll()
    setFrameDrawnServerWorkspaces(ENV, new Set())
    setPureClientServerEnvironment(ENV, null)
    resetPendingFrameDrawnFollowsForTests()

    // 2. Popped-out window owns WT: its layout stream draws WT and follow moves it to C2.
    stubWindowOwnership('win-popout', 'workspace')
    setWindowOwnershipSnapshot(ownership)
    const popoutStore = createTestStore()
    popoutStore.setState({ activeWorktreeId: WT })
    await mountFrameDrawnWorkspace(popoutStore, { [WT]: INITIAL_LAYOUT })
    expect(activeGroupTabId(popoutStore, WT)).toBe('agent-session:sess-1')

    const popoutFollowPatch = applyWebSessionTabsSnapshotWithContext(
      popoutStore.getState(),
      chatAndTerminalSnapshot({
        activeTabId: 'agent-session:sess-2',
        activeTabType: 'agent-session',
        navigationIntent: 'follow',
        snapshotVersion: 3
      }),
      ENV,
      NOW + 20
    )
    popoutStore.setState(popoutFollowPatch)
    expect(activeGroupTabId(popoutStore, WT)).toBe('agent-session:sess-2')
    expect(popoutStore.getState().activeTabType).toBe('agent-session')

    // Ordinary activation still does not move the popped-out window back to C1.
    const popoutOrdinaryPatch = applyWebSessionTabsSnapshotWithContext(
      popoutStore.getState(),
      chatAndTerminalSnapshot({
        activeTabId: 'agent-session:sess-1',
        activeTabType: 'agent-session',
        snapshotVersion: 4
      }),
      ENV,
      NOW + 30
    )
    popoutStore.setState(popoutOrdinaryPatch)
    expect(activeGroupTabId(popoutStore, WT)).toBe('agent-session:sess-2')
  })

  it('honors a follow whose snapshot arrives right before the layout frame adding that tab', async () => {
    const store = createTestStore()
    store.setState({ activeWorktreeId: WT })
    const { stream, sender } = await mountFrameDrawnWorkspace(store)
    expect(activeGroupTabId(store, WT)).toBe('agent-session:sess-1')

    // Follow arrives for sess-3 before the server layout frame lists sess-3.
    const earlyPatch = applyWebSessionTabsSnapshotWithContext(
      store.getState(),
      chatAndTerminalSnapshot({
        activeTabId: 'agent-session:sess-3',
        activeTabType: 'agent-session',
        navigationIntent: 'follow',
        snapshotVersion: 2,
        extraChatSessionIds: ['sess-3']
      }),
      ENV,
      NOW + 10
    )
    store.setState(earlyPatch)
    expect(activeGroupTabId(store, WT)).toBe('agent-session:sess-1')

    // Server layout frame arrives with sess-3; owning window selects it on draw.
    const withSess3 = serverLayout([
      chatTab('sess-1', NOW),
      chatTab('sess-2', NOW + 1),
      splitTerminalTab('host-tab-1'),
      chatTab('sess-3', NOW + 2)
    ])
    mocks.streams!.send(stream, sender.records(WT, withSess3, 2))
    await settle()

    expect(activeGroupTabId(store, WT)).toBe('agent-session:sess-3')
    expect(store.getState().activeTabType).toBe('agent-session')
  })

  it('moves only the tab window holding a split group when a follow targets a tab in that group', async () => {
    const wsIdentity = workspaceIdentityOf(toRuntimeExecutionHostId(ENV), WT)
    const splitGroupId = 'host-group-popped'
    const ownership = {
      claims: [
        {
          windowKey: 'win-tab',
          claims: [
            {
              kind: 'group' as const,
              hostId: toRuntimeExecutionHostId(ENV),
              workspaceKey: WT,
              groupId: splitGroupId
            }
          ]
        }
      ],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [wsIdentity]: [
          {
            windowKey: 'win-tab',
            tabIds: ['agent-session:sess-2', 'agent-session:sess-3'],
            agentSessionIds: ['sess-2', 'sess-3']
          }
        ]
      }
    }

    // 1. Main holds group 1 (sess-1); follow for sess-3 (in win-tab) must not move main.
    stubWindowOwnership('main', 'main')
    setWindowOwnershipSnapshot(ownership)
    const mainStore = createTestStore()
    mainStore.setState({ activeWorktreeId: WT })
    await mountFrameDrawnWorkspace(mainStore, { [WT]: serverLayout([chatTab('sess-1', NOW)]) })
    expect(activeGroupTabId(mainStore, WT)).toBe('agent-session:sess-1')

    mainStore.setState(
      applyWebSessionTabsSnapshotWithContext(
        mainStore.getState(),
        chatAndTerminalSnapshot({
          activeTabId: 'agent-session:sess-3',
          activeTabType: 'agent-session',
          navigationIntent: 'follow',
          snapshotVersion: 2,
          extraChatSessionIds: ['sess-3']
        }),
        ENV,
        NOW + 10
      )
    )
    expect(activeGroupTabId(mainStore, WT)).toBe('agent-session:sess-1')

    harness.uninstallAll()
    setFrameDrawnServerWorkspaces(ENV, new Set())
    setPureClientServerEnvironment(ENV, null)
    resetPendingFrameDrawnFollowsForTests()

    // 2. Popped-out tab window holds sess-2 & sess-3; follow for sess-3 moves win-tab.
    stubWindowOwnership('win-tab', 'tab')
    setWindowOwnershipSnapshot(ownership)
    const tabStore = createTestStore()
    tabStore.setState({ activeWorktreeId: WT })
    await mountFrameDrawnWorkspace(tabStore, {
      [WT]: {
        worktreeId: WT,
        groups: [{ id: splitGroupId, tabIds: ['agent-session:sess-2', 'agent-session:sess-3'] }],
        groupLayout: { type: 'leaf', groupId: splitGroupId },
        tabs: [chatTab('sess-2', NOW), chatTab('sess-3', NOW + 1)],
        editorFiles: [],
        browserTabs: []
      }
    })
    expect(activeGroupTabId(tabStore, WT)).toBe('agent-session:sess-2')

    tabStore.setState(
      applyWebSessionTabsSnapshotWithContext(
        tabStore.getState(),
        chatAndTerminalSnapshot({
          activeTabId: 'agent-session:sess-3',
          activeTabType: 'agent-session',
          navigationIntent: 'follow',
          snapshotVersion: 3,
          extraChatSessionIds: ['sess-3']
        }),
        ENV,
        NOW + 20
      )
    )
    expect(activeGroupTabId(tabStore, WT)).toBe('agent-session:sess-3')
    expect(tabStore.getState().activeTabType).toBe('agent-session')
  })
})
