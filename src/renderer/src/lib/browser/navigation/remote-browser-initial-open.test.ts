import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionBrowserTab } from '../../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RemoteBrowserRpcCall } from '@/components/browser-pane/stream-remote/remote-browser-page-session'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn(async () => ({ browserPageId: 'host-port-page' }))
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  assertRuntimeEnvironmentCapability: vi.fn(async () => {})
}))

const { setFrameDrawnServerWorkspaces } =
  await import('@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set')
const { useAppStore } = await import('@/store/index')
const { makeWorktree } = await import('@/store/slices/worktrees/worktree.test-fixture')
const { markHydratedBrowserPageHandles } =
  await import('@/store/slices/browser/hosts/browser-initialization-presentation-ownership')
const staging = await import('@/runtime/browser/creation/web-runtime-browser-tab-staging')
const { openWorkspacePortInStreamedBrowser } =
  await import('@/lib/workspace-ports/workspace-port-remote-browser-open')
const { applyWebSessionTabsSnapshot } =
  await import('@/runtime/web-session-tabs-sync/snapshots/snapshot-api')
const { makeSnapshot } =
  await import('@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture')
const { runRemoteBrowserNavigationCommand } =
  await import('@/components/browser-pane/stream-remote/remote-browser-page-navigation-command')
const { createHarness, rpcError } =
  await import('@/components/browser-pane/stream-remote/remote-browser-stream-lifecycle-test-harness')
const initialOpen = await import('./remote-browser-initial-open')

const {
  clearRemoteBrowserPendingInitialOpen: clear,
  followRemoteBrowserInitialOpenGoto,
  isRemoteBrowserInitialOpenUrl,
  isRemoteBrowserPendingInitialOpen: isPending,
  markRemoteBrowserPendingInitialOpen: mark,
  settleRemoteBrowserPendingInitialOpen: settle,
  shouldShowRemoteBrowserNewTabPage,
  transferRemoteBrowserPendingInitialOpen: transfer
} = initialOpen

const ENV = 'env-1'
const WT = 'wt-1'
const MALFORMED_UNC = '\\\\bad%host\\share'
const LONE_SURROGATE_PATH = '/tmp/\uD800'
const initialState = useAppStore.getState()
const touched = new Set<string>()

function stage(url: string, remotePageId: string, clientHosted = false) {
  const staged = staging.stageWebRuntimeBrowserTab({
    environmentId: ENV,
    worktreeId: WT,
    remotePageId,
    url,
    activate: true,
    clientHosted
  })
  if (staged) {
    touched.add(staged.pageId)
  }
  return staged
}

function setPageUrl(pageId: string, url: string): void {
  useAppStore.setState((state) => ({
    browserPagesByWorkspace: Object.fromEntries(
      Object.entries(state.browserPagesByWorkspace).map(([workspaceId, pages]) => [
        workspaceId,
        pages.map((page) => (page.id === pageId ? { ...page, url } : page))
      ])
    )
  }))
}

function reportHostPage(
  remotePageId: string,
  fields: Pick<RuntimeMobileSessionBrowserTab, 'url' | 'title' | 'loading'>,
  snapshotVersion: number
): void {
  const snapshot = makeSnapshot(
    [
      {
        type: 'browser',
        id: remotePageId,
        browserWorkspaceId: remotePageId,
        browserPageId: remotePageId,
        ...fields,
        canGoBack: false,
        canGoForward: false,
        isActive: true
      }
    ],
    { worktree: WT, activeTabId: remotePageId, activeTabType: 'browser', snapshotVersion }
  )
  useAppStore.setState((state) => applyWebSessionTabsSnapshot(state, snapshot, ENV))
}

/** A row the host already mirrors under its own page id, as a snapshot would add it. */
function mirrorRow(pageId: string, url = 'about:blank'): string {
  const workspace = useAppStore.getState().createBrowserTab(WT, url, {
    activate: false,
    browserPageId: pageId,
    browserRuntimeEnvironmentId: ENV
  })
  useAppStore
    .getState()
    .setRemoteBrowserPageHandle(pageId, { environmentId: ENV, remotePageId: pageId })
  touched.add(pageId)
  return workspace.id
}

describe('remote browser pending initial open', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useAppStore.setState({
      repos: [
        {
          id: 'repo-remote',
          path: '/remote/repo',
          displayName: 'remote',
          badgeColor: '#000',
          addedAt: 0,
          executionHostId: `runtime:${ENV}`
        }
      ],
      worktreesByRepo: {
        'repo-remote': [
          makeWorktree({
            id: WT,
            repoId: 'repo-remote',
            path: '/remote/repo',
            hostId: `runtime:${ENV}`
          })
        ]
      }
    })
  })
  afterEach(() => {
    for (const pageId of touched) {
      clear(pageId)
    }
    touched.clear()
    // Handle records are replaced only through the ownership annotation the store checks.
    useAppStore.setState(
      {
        ...initialState,
        remoteBrowserPageHandlesByPageId: markHydratedBrowserPageHandles({
          ...initialState.remoteBrowserPageHandlesByPageId
        })
      },
      true
    )
    vi.useRealTimers()
  })

  it.each(['missing', 'superseded'] as const)(
    'keeps an interrupted server row when its retry is %s',
    async (outcome) => {
      const pending = Promise.withResolvers<unknown>()
      const methods: string[] = []
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the probe returns the tab metadata read by the pane.
      const callRpc = (async (_target, method) => {
        methods.push(method)
        if (methods.length === 1) {
          throw rpcError('runtime_unavailable', 'offline')
        }
        if (methods.length === 2) {
          return pending.promise
        }
        return { tab: { title: 'Restored' } }
      }) as RemoteBrowserRpcCall
      const harness = createHarness({ supportsScreencast: () => true, callRpc })
      const { lifecycle, identity } = harness
      mirrorRow(identity.tabId)
      setFrameDrawnServerWorkspaces(ENV, new Set([WT]))
      try {
        const park = lifecycle.open()
        await vi.advanceTimersByTimeAsync(0)
        lifecycle.contactRegained()
        await vi.advanceTimersByTimeAsync(0)
        if (outcome === 'superseded') {
          park()
          lifecycle.open()
          await vi.advanceTimersByTimeAsync(0)
          harness.streams[0].emitReady()
          pending.reject(rpcError('runtime_unavailable', 'stale'))
          await vi.advanceTimersByTimeAsync(0)
          expect(lifecycle.tokens.remotePage).toBe(identity.tabId)
        } else {
          pending.reject(rpcError('browser_tab_not_found', 'absent'))
          await vi.advanceTimersByTimeAsync(0)
          expect(harness.reconnectOffered).toBe(true)
        }
        expect(harness.closedPages).toEqual([])
        expect(methods).not.toContain('browser.tabCreate')
      } finally {
        lifecycle.dispose()
        setFrameDrawnServerWorkspaces(ENV, new Set())
      }
    }
  )

  it('only marks http(s) addresses and never throws on input that fails to normalize or parse', () => {
    expect(isRemoteBrowserInitialOpenUrl('https://example.com/docs')).toBe(true)
    expect(isRemoteBrowserInitialOpenUrl('about:blank')).toBe(false)
    expect(isRemoteBrowserInitialOpenUrl('data:text/html,')).toBe(false)
    expect(isRemoteBrowserInitialOpenUrl('javascript:alert(1)')).toBe(false)
    expect(isRemoteBrowserInitialOpenUrl('file:///etc/hosts')).toBe(false)
    expect(isRemoteBrowserInitialOpenUrl(MALFORMED_UNC)).toBe(false)
    expect(isRemoteBrowserInitialOpenUrl(LONE_SURROGATE_PATH)).toBe(false)
  })

  it('stages and restages malformed addresses without throwing, stranding or marking', () => {
    for (const url of [MALFORMED_UNC, LONE_SURROGATE_PATH]) {
      const staged = stage(url, `remote-${url.length}`, true)!
      expect(useAppStore.getState().remoteBrowserPageHandlesByPageId[staged.pageId]?.staged).toBe(
        true
      )
      staging.restageWebRuntimeBrowserTabHostingIntent(staged, {
        environmentId: ENV,
        worktreeId: WT,
        remotePageId: staged.pageId,
        clientHosted: false,
        url
      })
      expect(isPending(staged.pageId)).toBe(false)
      expect(stage(url, `server-${url.length}`)).not.toBeNull()
    }
  })

  it('holds 60s before settle and 20s after it, leaving no timer once cleared', () => {
    touched.add('page-1')
    mark('page-1')
    vi.advanceTimersByTime(59_999)
    expect(isPending('page-1')).toBe(true)
    settle('page-1')
    vi.advanceTimersByTime(19_999)
    expect(isPending('page-1')).toBe(true)
    vi.advanceTimersByTime(1)
    expect(isPending('page-1')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the original deadline when the open moves to another row, before and after settle', () => {
    touched.add('from').add('to')
    mark('from')
    vi.advanceTimersByTime(50_000)
    transfer('from', 'to')
    vi.advanceTimersByTime(9_999)
    expect(isPending('to')).toBe(true)
    vi.advanceTimersByTime(1)
    expect(isPending('to')).toBe(false)

    mark('from')
    settle('from')
    vi.advanceTimersByTime(15_000)
    transfer('from', 'to')
    vi.advanceTimersByTime(4_999)
    expect(isPending('to')).toBe(true)
    vi.advanceTimersByTime(1)
    expect(isPending('to')).toBe(false)
  })

  it('keeps a duplicate-mirror discard on the mirror row, settles it through the old id, and ends it on commit', () => {
    mirrorRow('host-page')
    const staged = stage('https://example.com/docs', 'provisional-page')!
    expect(isPending(staged.pageId)).toBe(true)
    staging.rehomeStagedWebRuntimeBrowserTab(staged, {
      environmentId: ENV,
      worktreeId: WT,
      remotePageId: 'host-page'
    })
    expect(useAppStore.getState().remoteBrowserPageHandlesByPageId[staged.pageId]).toBeUndefined()
    expect(isPending('host-page')).toBe(true)
    settle(staged.pageId)
    vi.advanceTimersByTime(19_999)
    expect(isPending('host-page')).toBe(true)
    setPageUrl('host-page', 'https://example.com/docs')
    expect(isPending('host-page')).toBe(false)
  })

  it('ends on an authoritative commit without a blank report, and never on the staged address', () => {
    const staged = stage('https://example.com/docs', 'remote-b')!
    useAppStore.getState().updateBrowserPageState(staged.pageId, { loading: true })
    expect(isPending(staged.pageId)).toBe(true)
    useAppStore.getState().setRemoteBrowserPageHandle(staged.pageId, {
      environmentId: ENV,
      remotePageId: 'remote-b'
    })
    setPageUrl(staged.pageId, 'https://example.com/docs/')
    expect(isPending(staged.pageId)).toBe(false)
    setPageUrl(staged.pageId, 'about:blank')
    expect(shouldShowRemoteBrowserNewTabPage(true, isPending(staged.pageId))).toBe(true)
  })

  it('ends on adoption that changes only the handle, so a later host blank shows the New Tab page', () => {
    const staged = stage('https://example.com/docs', 'remote-same')!
    useAppStore.getState().setBrowserPageViewportPreset(staged.pageId, null)
    const pages = useAppStore.getState().browserPagesByWorkspace
    expect(useAppStore.getState().remoteBrowserPageHandlesByPageId[staged.pageId]?.staged).toBe(
      true
    )
    expect(isPending(staged.pageId)).toBe(true)
    reportHostPage(
      'remote-same',
      { url: 'https://example.com/docs', title: 'https://example.com/docs', loading: false },
      1
    )
    expect(useAppStore.getState().browserPagesByWorkspace).toBe(pages)
    expect(useAppStore.getState().remoteBrowserPageHandlesByPageId[staged.pageId]?.staged).toBe(
      undefined
    )
    expect(isPending(staged.pageId)).toBe(false)
    reportHostPage('remote-same', { url: 'about:blank', title: 'New Tab', loading: false }, 2)
    expect(useAppStore.getState().browserPagesByWorkspace[staged.workspaceId]?.[0]?.url).toBe(
      'about:blank'
    )
    expect(shouldShowRemoteBrowserNewTabPage(true, isPending(staged.pageId))).toBe(true)
  })

  it('ends when placement restages a server open onto this client', () => {
    const staged = stage('https://example.com/docs', 'remote-r')!
    expect(isPending(staged.pageId)).toBe(true)
    const restaged = staging.restageWebRuntimeBrowserTabHostingIntent(staged, {
      environmentId: ENV,
      worktreeId: WT,
      remotePageId: 'remote-r',
      clientHosted: true,
      url: 'https://example.com/docs'
    })
    expect(restaged.clientHosted).toBe(true)
    expect(isPending(staged.pageId)).toBe(false)
  })

  it('keeps a streamed port open through Reload and the first host blank, then ends on commit', async () => {
    await openWorkspacePortInStreamedBrowser({
      environmentId: ENV,
      worktreeId: WT,
      url: 'http://localhost:3000/',
      createBrowserTab: useAppStore.getState().createBrowserTab,
      setRemoteBrowserPageHandle: useAppStore.getState().setRemoteBrowserPageHandle
    })
    const state = useAppStore.getState()
    const workspaceId = state.browserTabsByWorktree[WT]![0].id
    const page = state.browserPagesByWorkspace[workspaceId]![0]
    touched.add(page.id)
    expect(isPending(page.id)).toBe(true)

    const harness = createHarness()
    harness.identity.tabId = page.id
    harness.seedStoredHandle({ environmentId: ENV, remotePageId: 'host-port-page' })
    const { tokens } = harness.lifecycle
    const reload = runRemoteBrowserNavigationCommand(
      {
        browserTab: page,
        stagedPage: false,
        lifecycle: harness.lifecycle,
        runtimeWorktree: WT,
        runtimeTarget: () => ({ kind: 'environment', environmentId: ENV }),
        createRemoteOperationToken: () => tokens.createOperationToken(),
        isCurrentRemoteOperationToken: (token) => tokens.isCurrent(token),
        onUpdatePageState: state.updateBrowserPageState,
        closeMissingRemotePage: () => {},
        setPaneNotice: () => {},
        setPaneBusy: () => {},
        navigationSequence: { current: 0 },
        applyRemoteTabMetadata: () => {},
        readFiledRemoteHistoryUrl: () => undefined,
        countRemoteRevisit: () => {}
      },
      'browser.reload'
    )
    expect(useAppStore.getState().browserPagesByWorkspace[workspaceId]?.[0]?.loading).toBe(true)
    expect(isPending(page.id)).toBe(true)

    reportHostPage('host-port-page', { url: 'about:blank', title: 'New Tab', loading: true }, 1)
    expect(useAppStore.getState().browserPagesByWorkspace[workspaceId]?.[0]?.url).toBe(
      'about:blank'
    )
    expect(shouldShowRemoteBrowserNewTabPage(true, isPending(page.id))).toBe(false)
    reportHostPage(
      'host-port-page',
      { url: 'http://localhost:3000/', title: 'Dev server', loading: false },
      2
    )
    expect(isPending(page.id)).toBe(false)
    await reload
  })

  it('does not re-arm from the old address when handle-less navigation creates the page', async () => {
    const harness = createHarness()
    touched.add(harness.identity.tabId)
    const token = harness.lifecycle.tokens.createOperationToken()!
    await harness.lifecycle.session.resolveNavigationPage(token)
    expect(harness.rpcLog).toContain('browser.tabCreate')
    expect(isPending(harness.identity.tabId)).toBe(false)

    harness.seedStoredHandle(null)
    await harness.lifecycle.session.ensureRemotePage(
      harness.lifecycle.tokens.createOperationToken()!
    )
    expect(isPending(harness.identity.tabId)).toBe(true)
  })

  it('keeps a local-origin mark after changing the viewport preset and clears on a same-URL host commit', () => {
    const pageId = 'preset-page'
    const url = 'https://example.com/docs'
    const workspaceId = mirrorRow(pageId, url)
    mark(pageId, 'local')

    useAppStore.getState().setBrowserPageViewportPreset(pageId, 'tablet')
    expect(useAppStore.getState().browserPagesByWorkspace[workspaceId]?.[0]?.viewportPresetId).toBe(
      'tablet'
    )
    expect(isPending(pageId)).toBe(true)

    reportHostPage(pageId, { url, title: 'Docs', loading: false }, 1)
    expect(isPending(pageId)).toBe(false)
  })

  it.each(['succeeds', 'fails', 'becomes stale'] as const)(
    'keeps the newer create’s visibility and deadline when the earlier create %s',
    async (outcome) => {
      const earlierReply = Promise.withResolvers<{ browserPageId: string }>()
      const newerReply = Promise.withResolvers<{ browserPageId: string }>()
      const createReplies = [earlierReply.promise, newerReply.promise]
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This fake sends the payload for the exercised RPCs.
      const callRpc = (async (_target: unknown, method: string) => {
        if (method === 'browser.tabCreate') {
          return createReplies.shift()!
        }
        if (method === 'browser.tabShow') {
          throw rpcError('browser_tab_not_found', 'Browser page was not found')
        }
        return { closed: true }
      }) as RemoteBrowserRpcCall
      const { identity, lifecycle } = createHarness({ callRpc })
      const { tokens, session } = lifecycle
      mirrorRow(identity.tabId, 'https://example.test/')

      const earlier = session.ensureRemotePage(tokens.createOperationToken()!)
      await vi.advanceTimersByTimeAsync(1_000)
      if (outcome === 'becomes stale') {
        tokens.supersedeOperations()
      }
      const newer = session.ensureRemotePage(tokens.createOperationToken()!)
      await vi.advanceTimersByTimeAsync(0)
      expect(isPending(identity.tabId)).toBe(true)

      if (outcome === 'fails') {
        earlierReply.reject(new Error('create failed'))
        await expect(earlier).rejects.toThrow('create failed')
      } else {
        earlierReply.resolve({ browserPageId: 'earlier-page' })
        expect(await earlier).toBe(outcome === 'becomes stale' ? null : 'earlier-page')
      }
      expect(shouldShowRemoteBrowserNewTabPage(true, isPending(identity.tabId))).toBe(false)
      vi.advanceTimersByTime(59_999)
      expect(isPending(identity.tabId)).toBe(true)

      newerReply.resolve({ browserPageId: 'newer-page' })
      await expect(newer).resolves.toBe('newer-page')
      vi.advanceTimersByTime(19_999)
      expect(isPending(identity.tabId)).toBe(true)
      vi.advanceTimersByTime(1)
      expect(shouldShowRemoteBrowserNewTabPage(true, isPending(identity.tabId))).toBe(true)
    }
  )

  it('clears on a failed owner-pinned goto and settles on a successful one', async () => {
    touched.add('split-page')
    mark('split-page')
    await expect(
      followRemoteBrowserInitialOpenGoto('split-page', Promise.reject(new Error('net')))
    ).rejects.toThrow('net')
    expect(isPending('split-page')).toBe(false)

    mark('split-page')
    await followRemoteBrowserInitialOpenGoto('split-page', Promise.resolve('ok'))
    vi.advanceTimersByTime(19_999)
    expect(isPending('split-page')).toBe(true)
    vi.advanceTimersByTime(1)
    expect(isPending('split-page')).toBe(false)
  })

  it('ends on a load error and when the page is pruned, leaving no timer', () => {
    const errored = stage('https://example.com/a', 'remote-e')!
    useAppStore.getState().updateBrowserPageState(errored.pageId, {
      loadError: {
        code: -105,
        description: 'ERR_NAME_NOT_RESOLVED',
        validatedUrl: 'https://example.com/a'
      }
    })
    expect(isPending(errored.pageId)).toBe(false)

    const pruned = stage('https://example.com/b', 'remote-p')!
    useAppStore.getState().closeBrowserTab(pruned.workspaceId, { reason: 'cleanup' })
    expect(isPending(pruned.pageId)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
})
