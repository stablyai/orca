import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { projectSessionTabFileHosts } from '../../../../../shared/remote-runtime/session-graph/session-tab-file-host-projection'
import {
  UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH,
  type RuntimeMobileSessionTabsResult
} from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { useAppStore } from '@/store/index'
import { createWorkspaceAsleepCheck } from '@/lib/workspace/sidebar-visibility/sleeping-sweep-visibility'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { buildWorkspaceSessionKeyedWrite } from '@/lib/workspace/persistence/workspace-session-keyed-write'
import { createUnifiedTabSessionCache } from '@/lib/workspace/persistence/workspace-session-unified-tabs'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { browserPageNote } from '@/store/workspace-layout/frames/testing/browser-page-note.test-fixture'
import { buildMobileSessionTabSnapshots } from '../../sync-runtime-graph/mobile-session-snapshots'
import { getBrowserPageRemoteOwnerEnvironmentId } from '../../browser/ownership/remote-browser-tab-ownership'
import { setFrameDrawnServerWorkspaces } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { applyFreshWebSessionTabsSnapshots } from '../../web-session-tabs-sync/snapshots/snapshot-api'
import { resetMirroredTerminalTabsForTests } from '../../web-session-tabs-sync/terminal-handles/mirrored-terminal-tab-index'
import { resetWebSessionTabsSnapshotFreshnessForTests } from '../../web-session-tabs-sync/tracking/tracking-lifecycle'
import { applyMovedInSessionRehydration } from '@/app-shell/window-ownership/window-ownership-move-in-apply'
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
  SECOND_LEAF_ID,
  senderSnapshot,
  serverLayout,
  serverTerminalTab,
  sessionTabs,
  settle,
  surface,
  WT
} from './testing/server-layout-frames.test-fixture'

const DESKTOP = 'other-desktop'

type Mocks = {
  streams: ReturnType<typeof createFakeLayoutStreams> | null
  owners: Map<string, string>
  ownHostId: string | null
  rpcs: unknown[][]
}

const mocks = vi.hoisted((): Mocks => ({
  streams: null,
  owners: new Map(),
  ownHostId: null,
  rpcs: []
}))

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
  callRuntimeRpc: async (...args: unknown[]) => {
    mocks.rpcs.push(args.slice(0, 3))
    return { ok: true }
  }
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
    mocks.rpcs = []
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
    resetWebSessionTabsSnapshotFreshnessForTests()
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
    store.setState({
      activeWorktreeId: WT,
      groupsByWorktree: {},
      layoutByWorktree: {},
      activeGroupIdByWorktree: {}
    })
    mirrorSnapshot(store, DESKTOP, desktopFrame(['page'], 1))
    await send({ [WT]: layoutWithDesktopTab(['host-tab-1'], 'page') })
    expect(rows().groups).toEqual([[HOST_GROUP, ['web-terminal-host-tab-1', 'row-page']]])
    expect(store.getState().layoutByWorktree[WT]).toEqual({ type: 'leaf', groupId: HOST_GROUP })
    expect(store.getState().groupsByWorktree[WT]?.[0]?.activeTabId).toBe('web-terminal-host-tab-1')
    expect(store.getState().activeTabType).toBe('terminal')
  })

  it.each([
    ['before', true],
    ['after', false]
  ])('shows a page listed %s a server frame without groups', async (_when, isPageFirst) => {
    const { store, send, rows } = open()
    store.setState({
      activeWorktreeId: WT,
      activeTabType: 'terminal',
      activeTabTypeByWorktree: {},
      tabsByWorktree: {},
      unifiedTabsByWorktree: {},
      groupsByWorktree: {},
      layoutByWorktree: {},
      activeGroupIdByWorktree: {}
    })
    const sendPage = () => mirrorSnapshot(store, DESKTOP, desktopFrame(['page'], 1))
    const sendEmpty = () => send({ [WT]: layoutWithDesktopTab([], 'page') })
    const view = () => {
      const state = store.getState()
      return {
        groups: state.groupsByWorktree[WT]?.map((group) => [group.tabOrder, group.activeTabId]),
        rowGroupId: state.unifiedTabsByWorktree[WT]?.[0]?.groupId,
        layout: state.layoutByWorktree[WT],
        activeGroupId: state.activeGroupIdByWorktree[WT],
        selection: [state.activeTabType, state.activeBrowserTabId],
        count: state.reconcileWorktreeTabModel(WT).renderableTabCount
      }
    }
    if (isPageFirst) {
      sendPage()
      expect(view().count).toBe(0)
      await sendEmpty()
    } else {
      await sendEmpty()
      sendPage()
    }
    const groupId = store.getState().groupsByWorktree[WT]?.[0]?.id
    expect(groupId).toEqual(expect.any(String))
    const shown = {
      groups: [[['row-page'], 'row-page']],
      rowGroupId: groupId,
      layout: { type: 'leaf', groupId },
      activeGroupId: groupId,
      selection: ['browser', 'tab-page'],
      count: 1
    }
    expect(view()).toEqual(shown)
    await sendEmpty()
    expect(view()).toEqual(shown)

    await send({ [WT]: layoutWithDesktopTab(['host-tab-1'], 'page') })
    expect(rows().groups).toEqual([[HOST_GROUP, ['web-terminal-host-tab-1', 'row-page']]])
  })

  it.each([HOST_GROUP, 'g2'])(
    'leaves one pane when the server drops its split while the page is in %s',
    async (groupId) => {
      const { store, send, rows } = open()
      await send({
        [WT]: {
          ...layoutWithDesktopTab(['host-tab-1', 'host-tab-2'], 'page'),
          groups: [
            { id: HOST_GROUP, tabIds: ['host-tab-1'] },
            { id: 'g2', tabIds: ['host-tab-2'] }
          ],
          groupLayout: {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', groupId: HOST_GROUP },
            second: { type: 'leaf', groupId: 'g2' }
          }
        }
      })
      store.setState({ activeGroupIdByWorktree: { [WT]: groupId } })
      mirrorSnapshot(store, DESKTOP, desktopFrame(['page'], 1))
      expect(rows().groups).toHaveLength(2)
      expect(rows().groups.find(([id]) => id === groupId)?.[1]).toContain('row-page')

      await send({
        [WT]: { ...layoutWithDesktopTab([], 'page'), groups: [], groupLayout: undefined }
      })
      expect(rows().groups).toEqual([[groupId, ['row-page']]])
      expect(store.getState().layoutByWorktree[WT]).toEqual({ type: 'leaf', groupId })
    }
  )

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

  it('keeps the note on a tab the server runs, which main does not hold, until the tab is back', async () => {
    const { store, send, rows } = open()
    await send({ [WT]: withServerRunTab(serverLayout([]), 'srv') })
    store.getState().addBrowserPageAnnotation(browserPageNote('srv', 'fix the header'))

    await send({ [WT]: serverLayout([]) })
    expect(rows().pages).toEqual([])
    await send({ [WT]: withServerRunTab(serverLayout([]), 'srv') })
    expect(store.getState().browserAnnotationsByPageId.srv).toHaveLength(1)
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
      store.getState().browserTabsByWorktree[WT]?.map((tab) => [tab.title, tab.isPairedDesktopPage])
    ).toEqual([
      ['srv', undefined],
      ['own', true]
    ])
    expect(
      store.getState().unifiedTabsByWorktree[WT]?.find((tab) => tab.id === 'row-srv')
        ?.executionHostId
    ).toBe('runtime:web-env-1')

    mirrorSnapshot(store, DESKTOP, desktopFrame(['srv', 'own'], 2))
    expect(owners()).toEqual({ srv: ENV, own: DESKTOP })
    mirrorSnapshot(store, DESKTOP, desktopFrame([], 3))
    expect(owners()).toEqual({ srv: ENV })
  })

  it('sleeps without closing the other desktop’s page, which stays listed but is no activity here', async () => {
    const { store, send, rows } = open()
    const worktree = makeWorktree({
      id: WT,
      repoId: 'repo',
      hostId: toRuntimeExecutionHostId(ENV)
    })
    store.setState({ worktreesByRepo: { repo: [worktree] } })
    await send({ [WT]: withServerRunTab(serverLayout([]), 'srv') })
    mirrorSnapshot(store, DESKTOP, desktopFrame(['own'], 1))
    const isAsleep = () => createWorkspaceAsleepCheck(store.getState())(worktree)
    expect(isAsleep()).toBe(false)

    store.getState().shutdownWorktreeBrowsers(WT, { keepPairedDesktopTabs: true })
    const tabCloses = () => mocks.rpcs.filter(([, method]) => method === 'browser.tabClose')
    expect(tabCloses()).toEqual([])
    expect(rows().pages).toEqual([['own', DESKTOP]])
    expect(isAsleep()).toBe(true)
    mirrorSnapshot(store, DESKTOP, desktopFrame(['own', 'second'], 2))
    expect(isAsleep()).toBe(true)

    store.getState().closeBrowserTab('tab-own')
    expect(tabCloses()).toEqual([
      [
        { kind: 'environment', environmentId: DESKTOP },
        'browser.tabClose',
        { worktree: `id:${WT}`, page: 'own' }
      ]
    ])
  })

  it('keeps the server’s groups, layout and the selection through the other desktop’s frames', async () => {
    const { store, send } = open()
    const drawn = withServerRunTab(
      serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'pty')]),
      'srv'
    )
    await send({
      [WT]: {
        ...drawn,
        groups: [...drawn.groups, { id: 'empty-group', tabIds: [] }],
        groupLayout: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', groupId: HOST_GROUP },
          second: { type: 'leaf', groupId: 'empty-group' }
        }
      }
    })
    store.setState({
      activeWorktreeId: WT,
      activeGroupIdByWorktree: { [WT]: 'empty-group' },
      activeBrowserTabId: 'tab-srv',
      activeBrowserTabIdByWorktree: {},
      activeTabType: 'browser',
      activeTabTypeByWorktree: {}
    })
    const view = () => {
      const state = store.getState()
      return {
        groups: state.groupsByWorktree[WT]?.map((group) => [group.id, group.tabOrder]),
        layout: state.layoutByWorktree[WT],
        activeGroup: state.activeGroupIdByWorktree[WT],
        browser: [state.activeBrowserTabId, state.activeBrowserTabIdByWorktree[WT]],
        type: [state.activeTabType, state.activeTabTypeByWorktree[WT]]
      }
    }
    const before = {
      groups: [
        [HOST_GROUP, ['web-terminal-host-tab-1', 'row-srv']],
        ['empty-group', []]
      ],
      layout: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: HOST_GROUP },
        second: { type: 'leaf', groupId: 'empty-group' }
      },
      activeGroup: 'empty-group',
      browser: ['tab-srv', undefined],
      type: ['browser', undefined]
    }
    expect(view()).toEqual(before)
    const groups = store.getState().groupsByWorktree

    mirrorSnapshot(store, DESKTOP, desktopFrame([], 1))
    expect(view()).toEqual(before)
    expect(store.getState().groupsByWorktree).toBe(groups)

    mirrorSnapshot(store, DESKTOP, desktopFrame(['own'], 2))
    expect(view()).toEqual({
      ...before,
      groups: [before.groups[0], ['empty-group', ['row-own']]]
    })
    mirrorSnapshot(store, DESKTOP, desktopFrame([], 3))
    expect(view()).toEqual(before)

    mirrorSnapshot(store, DESKTOP, desktopFrame(['own'], 4))
    store.setState({
      activeGroupIdByWorktree: { [WT]: HOST_GROUP },
      activeBrowserTabId: 'tab-own',
      activeBrowserTabIdByWorktree: { [WT]: 'tab-own' },
      activeTabTypeByWorktree: { [WT]: 'browser' }
    })
    mirrorSnapshot(store, DESKTOP, desktopFrame([], 5))
    expect(view()).toEqual({
      ...before,
      activeGroup: HOST_GROUP,
      browser: ['tab-srv', 'tab-srv'],
      type: ['terminal', 'terminal']
    })
  })

  it('moves the window off a closed page of the other desktop when the workspace remembers another tab', async () => {
    const { store, send } = open()
    const layout = (terminals: string[]): PublishedWorkspaceLayout => {
      const drawn = withServerRunTab(
        serverLayout(terminals.map((id) => serverTerminalTab(id, LEAF_ID, `pty-${id}`))),
        'srv'
      )
      return {
        ...drawn,
        groups: [
          { id: HOST_GROUP, tabIds: terminals },
          { id: 'g2', tabIds: ['row-srv'] }
        ],
        groupLayout: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', groupId: HOST_GROUP },
          second: { type: 'leaf', groupId: 'g2' }
        }
      }
    }
    await send({ [WT]: layout(['t1']) })
    store.setState({
      activeWorktreeId: WT,
      activeGroupIdByWorktree: { [WT]: HOST_GROUP },
      activeTabType: 'terminal',
      activeTabTypeByWorktree: { [WT]: 'terminal' },
      activeBrowserTabId: 'tab-srv',
      activeBrowserTabIdByWorktree: { [WT]: 'tab-srv' },
      activeTabId: 'web-terminal-t1',
      activeTabIdByWorktree: { [WT]: 'web-terminal-t1' }
    })
    const shown = () => {
      const state = store.getState()
      return [state.activeTabType, state.activeBrowserTabId, state.activeTabId]
    }

    mirrorSnapshot(store, DESKTOP, desktopFrame(['own'], 1))
    await send({ [WT]: layout([]) })
    expect(shown()).toEqual(['browser', 'tab-own', null])
    await send({ [WT]: layout(['t3']) })
    mirrorSnapshot(store, DESKTOP, desktopFrame([], 2))
    expect(shown()).toEqual(['terminal', 'tab-srv', 'web-terminal-t3'])
  })

  it('keeps the server’s agent status through the other desktop’s frames', async () => {
    const { store, send } = open()
    await send({ [WT]: serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'pty')]) })
    const terminal = surface('host-tab-1', LEAF_ID, 'terminal-1')
    mirrorSnapshot(store, ENV, {
      ...sessionTabs([terminal], 2),
      tabs: [
        {
          ...terminal,
          agentStatus: {
            state: 'working',
            prompt: 'fix the build',
            agentType: 'claude',
            paneKey: `host-tab-1:${LEAF_ID}`,
            worktreeId: WT,
            connectionId: null,
            updatedAt: NOW,
            stateStartedAt: NOW,
            stateHistory: []
          }
        }
      ]
    })
    const status = () =>
      store.getState().agentStatusByPaneKey.get(`web-terminal-host-tab-1:${LEAF_ID}`)
    const working = { state: 'working', connectionId: null }
    expect(status()).toMatchObject(working)

    mirrorSnapshot(store, DESKTOP, desktopFrame([], 1))
    expect(status()).toMatchObject(working)
    mirrorSnapshot(store, DESKTOP, desktopFrame(['own'], 2))
    expect(status()).toMatchObject(working)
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

  describe('in a workspace an older server’s session tabs draw', () => {
    const OLDER_SERVERS = [
      { ...CAPABLE, capable: false },
      { ...CAPABLE, environmentId: DESKTOP, capable: false }
    ]
    const drawnIds = (store: ReturnType<typeof createTestStore>) => ({
      browserTabs: (store.getState().browserTabsByWorktree[WT] ?? []).map((tab) => tab.id),
      rows: (store.getState().unifiedTabsByWorktree[WT] ?? []).map((tab) => tab.id)
    })
    function storeShowingDesktopPages(pages: string[]) {
      const store = harness.mirroredStore()
      harness.setServers(store, OLDER_SERVERS)
      store.setState({ worktreesByRepo: useAppStore.getState().worktreesByRepo })
      mirrorSnapshot(store, DESKTOP, desktopFrame(pages, 1))
      return store
    }

    it('saves none of the other desktop’s tabs, so a restart shows only what its next frame lists', () => {
      const store = storeShowingDesktopPages(['own', 'other'])
      store.setState({ activeBrowserTabIdByWorktree: { [WT]: 'tab-own' } })
      const saved = buildWorkspaceSessionPayload(store.getState())
      expect(saved.browserPagesByWorkspace).toEqual({})
      expect(saved.activeBrowserTabIdByWorktree).toEqual({ [WT]: null })
      const activeTabWrite = buildWorkspaceSessionKeyedWrite(
        store.getState(),
        new Map([['activeBrowserTabIdByWorktree', new Set([WT])]]),
        createUnifiedTabSessionCache()
      )
      expect(activeTabWrite?.entries).toEqual({ activeBrowserTabIdByWorktree: { [WT]: null } })

      const restarted = createTestStore()
      harness.setServers(restarted, OLDER_SERVERS)
      restarted.setState({ worktreesByRepo: useAppStore.getState().worktreesByRepo })
      restarted.getState().hydrateTabsSession(saved)
      restarted.getState().hydrateBrowserSession(saved)
      const terminalOnly = { browserTabs: [], rows: ['web-terminal-host-tab-1'] }
      expect(drawnIds(restarted)).toEqual(terminalOnly)

      mirrorSnapshot(restarted, DESKTOP, desktopFrame(['other'], 2))
      expect(drawnIds(restarted)).toEqual({
        browserTabs: ['tab-other'],
        rows: ['web-terminal-host-tab-1', 'row-other']
      })
      mirrorSnapshot(restarted, DESKTOP, desktopFrame([], 3))
      expect(drawnIds(restarted)).toEqual(terminalOnly)
    })

    it('keeps the streamed tab when the workspace moves into this window', () => {
      const store = storeShowingDesktopPages(['own'])
      const drawn = drawnIds(store)
      expect(drawn.browserTabs).toEqual(['tab-own'])
      const saved = buildWorkspaceSessionPayload(store.getState())
      store.getState().hydrateTabsSession(saved, { replaceWorkspaceKeys: [WT] })
      store.getState().hydrateBrowserSession(saved, { replaceWorkspaceKeys: [WT] })
      expect(drawnIds(store)).toEqual(drawn)
      expect(store.getState().remoteBrowserPageHandlesByPageId.own?.environmentId).toBe(DESKTOP)
    })

    const LAYOUT = {
      type: 'split' as const,
      direction: 'horizontal' as const,
      first: { type: 'leaf' as const, groupId: 'g-left' },
      second: { type: 'leaf' as const, groupId: 'g-right' }
    }
    const splitFrame = (): RuntimeMobileSessionTabsResult => ({
      ...sessionTabs(
        [
          surface('host-tab-1', LEAF_ID, 'terminal-1'),
          surface('host-tab-2', SECOND_LEAF_ID, 'terminal-2')
        ],
        1
      ),
      activeGroupId: 'g-left',
      tabGroups: [
        { id: 'g-left', activeTabId: 'host-tab-1', tabOrder: ['host-tab-1'] },
        { id: 'g-right', activeTabId: 'host-tab-2', tabOrder: ['host-tab-2'] }
      ],
      tabGroupLayout: LAYOUT
    })
    const emptyFrame = (publicationEpoch = 'epoch-1'): RuntimeMobileSessionTabsResult => ({
      ...sessionTabs([], 1),
      publicationEpoch,
      activeGroupId: null,
      activeTabType: null
    })
    function undrawnStore() {
      const store = createTestStore()
      mocks.owners.set(WT, ENV)
      harness.setServers(store, OLDER_SERVERS)
      store.setState({
        worktreesByRepo: useAppStore.getState().worktreesByRepo,
        activeWorktreeId: WT
      })
      return store
    }
    /** Decides and applies the frame, as its subscription does. */
    function receive(
      store: ReturnType<typeof createTestStore>,
      environmentId: string,
      frame: RuntimeMobileSessionTabsResult
    ) {
      store.setState(applyFreshWebSessionTabsSnapshots(store.getState(), [frame], environmentId))
    }
    const drawnGroups = (store: ReturnType<typeof createTestStore>) =>
      (store.getState().groupsByWorktree[WT] ?? []).map((group) => [
        group.id,
        group.tabOrder,
        group.activeTabId
      ])
    const PAGE_AND_SPLIT = [
      ['g-left', ['web-terminal-host-tab-1', 'row-page'], 'web-terminal-host-tab-1'],
      ['g-right', ['web-terminal-host-tab-2'], 'web-terminal-host-tab-2']
    ]

    it('takes the server’s split when the other desktop’s frame came first', () => {
      const store = undrawnStore()
      receive(store, DESKTOP, desktopFrame(['page'], 1))
      receive(store, ENV, splitFrame())
      expect(drawnGroups(store)).toEqual(PAGE_AND_SPLIT)
      const state = store.getState()
      expect(state.layoutByWorktree[WT]).toEqual(LAYOUT)
      expect(state.activeGroupIdByWorktree[WT]).toBe('g-left')
      expect([state.activeTabType, state.activeTabId]).toEqual([
        'terminal',
        'web-terminal-host-tab-1'
      ])
      expect(state.unifiedTabsByWorktree[WT]?.find((tab) => tab.id === 'row-page')?.groupId).toBe(
        'g-left'
      )
    })

    it('takes no unpublished frame for the server’s answer', () => {
      const store = undrawnStore()
      receive(store, DESKTOP, desktopFrame(['page'], 1))
      receive(store, ENV, emptyFrame(UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH))
      receive(store, DESKTOP, desktopFrame(['page'], 2))
      expect(drawnIds(store).rows).toEqual(['row-page'])
      expect(drawnGroups(store)).toEqual([])
      const renderableTabCount = () =>
        store.getState().reconcileWorktreeTabModel(WT).renderableTabCount
      expect(renderableTabCount()).toBe(0)
      receive(store, ENV, splitFrame())
      expect(renderableTabCount()).toBe(3)
      expect(drawnGroups(store)).toEqual(PAGE_AND_SPLIT)
    })

    it('leaves an empty group alone until the server answers, however many desktops list pages', () => {
      const store = undrawnStore()
      const groupId = store.getState().ensureWorktreeRootGroup(WT)
      receive(store, DESKTOP, desktopFrame(['page'], 1))
      receive(store, 'third-desktop', desktopFrame(['third'], 1))
      expect(drawnIds(store).rows).toEqual(['row-page', 'row-third'])
      expect(drawnGroups(store)).toEqual([[groupId, [], null]])
      receive(store, ENV, splitFrame())
      expect(drawnGroups(store)).toEqual([
        [
          groupId,
          ['web-terminal-host-tab-1', 'web-terminal-host-tab-2', 'row-page', 'row-third'],
          'web-terminal-host-tab-1'
        ]
      ])
    })

    it.each([
      ['before', [DESKTOP, ENV]],
      ['after', [ENV, DESKTOP]]
    ])('shows a page listed %s the server says the workspace is empty', (_when, senders) => {
      const store = undrawnStore()
      for (const sender of senders) {
        receive(store, sender, sender === ENV ? emptyFrame() : desktopFrame(['page'], 1))
      }
      expect(drawnGroups(store)).toEqual([[expect.any(String), ['row-page'], 'row-page']])
      const { activeTabType, activeBrowserTabId } = store.getState()
      expect([activeTabType, activeBrowserTabId]).toEqual(['browser', 'tab-page'])
    })

    it('selects the page left alone once the server’s last terminal closes', () => {
      const store = undrawnStore()
      receive(store, ENV, sessionTabs([surface('host-tab-1', LEAF_ID, 'terminal-1')], 1))
      receive(store, DESKTOP, desktopFrame(['page'], 1))
      expect(store.getState().activeTabType).toBe('terminal')

      receive(store, ENV, { ...emptyFrame(), snapshotVersion: 2 })
      expect(drawnGroups(store)).toEqual([[expect.any(String), ['row-page'], 'row-page']])
      const { activeTabType, activeBrowserTabId, activeTabId } = store.getState()
      expect([activeTabType, activeBrowserTabId, activeTabId]).toEqual([
        'browser',
        'tab-page',
        null
      ])
    })

    it('draws a moved-in split as saved when the other desktop’s frame came first', () => {
      const source = undrawnStore()
      receive(source, ENV, splitFrame())
      source.getState().focusGroup(WT, 'g-right')
      const session = buildWorkspaceSessionPayload(source.getState())
      resetWebSessionTabsSnapshotFreshnessForTests()

      const store = undrawnStore()
      receive(store, DESKTOP, desktopFrame(['page'], 1))
      applyMovedInSessionRehydration({
        store,
        isRuntimePartition: true,
        snapshot: { ownerByWorkspace: {}, claims: [] },
        entries: [],
        stillOwned: [WT],
        session
      })
      const state = store.getState()
      expect(drawnGroups(store)).toEqual(PAGE_AND_SPLIT)
      expect(state.layoutByWorktree[WT]).toEqual(LAYOUT)
      expect(state.activeGroupIdByWorktree[WT]).toBe('g-right')
    })
  })
})
