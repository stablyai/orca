import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { projectSessionTabFileHosts } from '../../../../../shared/remote-runtime/session-graph/session-tab-file-host-projection'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { buildMobileSessionTabSnapshots } from '../../sync-runtime-graph/mobile-session-snapshots'
import { getBrowserPageRemoteOwnerEnvironmentId } from '../../browser/ownership/remote-browser-tab-ownership'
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
  ownHostId: string | null
}

const mocks = vi.hoisted((): Mocks => ({ streams: null, owners: new Map(), ownHostId: null }))

vi.mock('../frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    ...args: Parameters<ReturnType<typeof createFakeLayoutStreams>['subscribe']>
  ) => mocks.streams!.subscribe(...args)
}))

vi.mock('../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner', () => ({
  mirroredRuntimeEnvironmentIdForWorkspace: (_state: unknown, key: string | null | undefined) =>
    key ? (mocks.owners.get(key) ?? null) : null
}))

vi.mock('../../browser/client-hosting/browser-client-host-identity', () => ({
  readBrowserClientHostId: () => mocks.ownHostId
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

/** Adds a tab whose page runs on the server itself. */
function withServerRunTab(
  layout: PublishedWorkspaceLayout,
  page: string
): PublishedWorkspaceLayout {
  const tabs: PublishedWorkspaceLayout['tabs'] = [
    ...layout.tabs,
    {
      id: `row-${page}`,
      kind: 'browser',
      entityId: `tab-${page}`,
      executionHostId: 'local',
      createdAt: NOW,
      customTitle: null,
      color: null
    }
  ]
  return {
    ...layout,
    tabs,
    groups: [{ id: HOST_GROUP, tabIds: tabs.map((tab) => tab.id) }],
    browserTabs: [...layout.browserTabs, { id: `tab-${page}`, createdAt: NOW, pageIds: [page] }]
  }
}

describe("a paired desktop's browser tab in a workspace a server's frames draw", () => {
  const harness = createServerHarness(mocks)

  beforeEach(() => {
    vi.stubGlobal('window', { api: {} })
    mocks.streams = createFakeLayoutStreams()
    mocks.owners.clear()
    mocks.ownHostId = null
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

  it('publishes to other desktops only its own tab, never one the server runs', async () => {
    mocks.ownHostId = 'desktop-client'
    const { store, send } = open()
    store.setState({ worktreesByRepo: useAppStore.getState().worktreesByRepo })
    const base = withServerRunTab(layoutWithDesktopTab(['host-tab-1'], 'own'), 'srv')
    await send({
      [WT]: {
        ...base,
        browserPagesByWorkspace: {
          'tab-own': [
            {
              id: 'own',
              workspaceId: 'tab-own',
              worktreeId: WT,
              url: 'https://example.com',
              title: 'own',
              loading: false,
              faviconUrl: null,
              canGoBack: false,
              canGoForward: false,
              loadError: null,
              createdAt: NOW
            }
          ]
        }
      }
    })
    const snapshot = buildMobileSessionTabSnapshots(store.getState(), false).find(
      (entry) => entry.worktree === WT
    )
    if (!snapshot) {
      throw new Error('the workspace was not published')
    }
    const browserIds = (kind: 'runtime' | 'mobile') =>
      projectSessionTabFileHosts(
        { ...snapshot, tabs: snapshot.tabs.filter((tab) => tab.type === 'browser') },
        kind
      ).tabs.map((tab) => tab.id)
    expect(browserIds('runtime')).toEqual(['row-own'])
    expect(browserIds('mobile')).toEqual(['row-own', 'row-srv'])
  })

  it('gives a tab the server runs back to the server when an older desktop listed it first', async () => {
    const { store, send, rows } = open()
    await send({ [WT]: serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'pty')]) })
    mirrorSnapshot(store, DESKTOP, desktopFrame(['srv', 'own'], 1))
    expect(rows().pages).toEqual([
      ['srv', DESKTOP],
      ['own', DESKTOP]
    ])

    const drawn = withServerRunTab(layoutWithDesktopTab(['host-tab-1'], 'own'), 'srv')
    await send({ [WT]: drawn })
    const owners = () => {
      const state = store.getState()
      return Object.fromEntries(
        (state.browserTabsByWorktree[WT] ?? []).flatMap((tab) =>
          (state.browserPagesByWorkspace[tab.id] ?? []).map((page) => [
            page.id,
            getBrowserPageRemoteOwnerEnvironmentId(state, page, ENV)
          ])
        )
      )
    }
    expect(owners()).toEqual({ srv: ENV, own: DESKTOP })
    expect(
      store.getState().unifiedTabsByWorktree[WT]?.find((tab) => tab.id === 'row-srv')
        ?.executionHostId
    ).toBe('runtime:web-env-1')

    mirrorSnapshot(store, DESKTOP, desktopFrame(['srv', 'own'], 2))
    expect(owners()).toEqual({ srv: ENV, own: DESKTOP })
    mirrorSnapshot(store, DESKTOP, desktopFrame([], 3))
    expect(owners()).toEqual({ srv: ENV })
  })

  it('takes no server tab from an older desktop while that tab is not drawn here yet', async () => {
    const { store, send, rows } = open()
    await send({ [WT]: withServerRunTab(serverLayout([]), 'srv') })
    store.setState({
      browserTabsByWorktree: {},
      browserPagesByWorkspace: {},
      unifiedTabsByWorktree: {}
    })
    mirrorSnapshot(store, DESKTOP, desktopFrame(['srv', 'own'], 1))
    expect(rows().pages).toEqual([['own', DESKTOP]])
  })
})
