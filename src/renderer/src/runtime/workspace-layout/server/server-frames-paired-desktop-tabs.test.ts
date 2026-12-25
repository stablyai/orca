import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { setFrameDrawnServerWorkspaces } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { resetMirroredTerminalTabsForTests } from '../../web-session-tabs-sync/terminal-handles/mirrored-terminal-tab-index'
import { mainLayoutFrameSender } from '../testing/main-loaded-layout-frames.test-fixture'
import {
  CAPABLE,
  createFakeLayoutStreams,
  createServerHarness,
  ENV,
  HOST_GROUP,
  LEAF_ID,
  mirrorSnapshot,
  NOW,
  senderSnapshot,
  serverLayout,
  serverTerminalTab,
  settle,
  WT
} from './testing/server-layout-frames.test-fixture'

const DESKTOP = 'other-desktop'

type Mocks = {
  streams: ReturnType<typeof createFakeLayoutStreams> | null
  owners: Map<string, string>
}

const mocks = vi.hoisted((): Mocks => ({ streams: null, owners: new Map() }))

vi.mock('../frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    ...args: Parameters<ReturnType<typeof createFakeLayoutStreams>['subscribe']>
  ) => mocks.streams!.subscribe(...args)
}))

vi.mock('../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner', () => ({
  mirroredRuntimeEnvironmentIdForWorkspace: (_state: unknown, key: string | null | undefined) =>
    key ? (mocks.owners.get(key) ?? null) : null
}))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async () => ({ ok: true })
}))

/** The other desktop's own tab list for the server's workspace. */
function desktopFrame(pages: string[], version: number): RuntimeMobileSessionTabsResult {
  return {
    worktree: WT,
    publicationEpoch: 'desktop-epoch',
    snapshotVersion: version,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabs: pages.map((page) => ({
      type: 'browser',
      id: `row-${page}`,
      title: page,
      browserWorkspaceId: `tab-${page}`,
      browserPageId: page,
      url: 'https://example.com',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      isActive: false
    }))
  }
}

/** The server's layout, which records the other desktop's page as that desktop's alone. */
function layoutWithDesktopTab(terminals: string[], page: string): PublishedWorkspaceLayout {
  const layout = serverLayout([
    ...terminals.map((id) => serverTerminalTab(id, LEAF_ID, `pty-${id}`)),
    {
      id: `row-${page}`,
      kind: 'browser',
      entityId: `tab-${page}`,
      executionHostId: 'local',
      createdAt: NOW,
      customTitle: null,
      color: null
    }
  ])
  return {
    ...layout,
    browserTabs: [
      {
        id: `tab-${page}`,
        clientHost: { browserHostClientId: 'desktop-client', desktopOnly: true, savedAt: NOW }
      }
    ]
  }
}

describe("a paired desktop's browser tab in a workspace a server's frames draw", () => {
  const harness = createServerHarness(mocks)

  beforeEach(() => {
    vi.stubGlobal('window', { api: {} })
    mocks.streams = createFakeLayoutStreams()
    mocks.owners.clear()
    resetMirroredTerminalTabsForTests()
    useAppStore.setState({
      worktreesByRepo: {
        repo: [makeWorktree({ id: WT, repoId: 'repo', hostId: toRuntimeExecutionHostId(ENV) })]
      }
    })
  })

  afterEach(() => {
    harness.uninstallAll()
    setFrameDrawnServerWorkspaces(ENV, new Set())
    resetMirroredTerminalTabsForTests()
    useAppStore.setState({ worktreesByRepo: {} })
    vi.unstubAllGlobals()
  })

  function open(servers = [CAPABLE, { ...CAPABLE, environmentId: DESKTOP, capable: false }]) {
    const store = harness.mirroredStore()
    harness.setServers(store, servers)
    harness.install(store)
    const stream = mocks.streams!.openTo(ENV)
    const sender = mainLayoutFrameSender()
    let seq = 0
    return {
      store,
      send: async (layouts: Record<string, PublishedWorkspaceLayout>) => {
        mocks.streams!.send(stream, senderSnapshot(sender, layouts, ++seq))
        await settle()
      },
      rows: () => {
        const state = store.getState()
        return {
          groups: (state.groupsByWorktree[WT] ?? []).map((group) => [group.id, group.tabOrder]),
          pages: (state.browserTabsByWorktree[WT] ?? []).flatMap((tab) =>
            (state.browserPagesByWorkspace[tab.id] ?? []).map((page) => [
              page.id,
              state.remoteBrowserPageHandlesByPageId[page.id]?.environmentId
            ])
          )
        }
      }
    }
  }

  it('hides a tab known only from the server, and keeps one its desktop streams until that desktop drops it', async () => {
    const { store, send, rows } = open()
    await send({ [WT]: layoutWithDesktopTab(['host-tab-1'], 'page') })
    expect(rows()).toEqual({ groups: [[HOST_GROUP, ['web-terminal-host-tab-1']]], pages: [] })

    mirrorSnapshot(store, DESKTOP, desktopFrame(['page'], 1))
    const shown = {
      groups: [[HOST_GROUP, ['web-terminal-host-tab-1', 'row-page']]],
      pages: [['page', DESKTOP]]
    }
    expect(rows()).toEqual(shown)

    await send({ [WT]: layoutWithDesktopTab(['host-tab-1', 'host-tab-2'], 'page') })
    expect(rows()).toEqual({
      ...shown,
      groups: [[HOST_GROUP, ['web-terminal-host-tab-1', 'row-page', 'web-terminal-host-tab-2']]]
    })

    mirrorSnapshot(store, DESKTOP, desktopFrame([], 2))
    await send({ [WT]: layoutWithDesktopTab(['host-tab-1'], 'page') })
    expect(rows()).toEqual({ groups: [[HOST_GROUP, ['web-terminal-host-tab-1']]], pages: [] })
  })

  it('puts a tab that came before the first frame in the server’s group', async () => {
    const { store, send, rows } = open()
    store.setState({ groupsByWorktree: {}, layoutByWorktree: {}, activeGroupIdByWorktree: {} })
    mirrorSnapshot(store, DESKTOP, desktopFrame(['page'], 1))
    await send({ [WT]: layoutWithDesktopTab(['host-tab-1'], 'page') })
    expect(rows().groups).toEqual([[HOST_GROUP, ['web-terminal-host-tab-1', 'row-page']]])
    expect(store.getState().layoutByWorktree[WT]).toEqual({ type: 'leaf', groupId: HOST_GROUP })
  })

  it('drops the tab once its desktop is unpaired or the server removes the workspace', async () => {
    const { store, send, rows } = open()
    await send({ [WT]: serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'pty')]) })
    mirrorSnapshot(store, DESKTOP, desktopFrame(['page'], 1))
    await send({})
    expect(rows().pages).toEqual([])

    await send({ [WT]: serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'pty')]) })
    mirrorSnapshot(store, DESKTOP, desktopFrame(['page'], 2))
    expect(rows().pages).toHaveLength(1)
    store.setState({ removedRuntimeEnvironmentIds: new Set([DESKTOP]) })
    await send({ [WT]: serverLayout([serverTerminalTab('host-tab-2', LEAF_ID, 'pty')]) })
    expect(rows().pages).toEqual([])
  })
})
