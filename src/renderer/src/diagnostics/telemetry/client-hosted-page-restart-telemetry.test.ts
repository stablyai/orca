// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hydrateStartupSessionStores } from '@/app-shell/startup/startup-session-stores'
import { applyMovedInSessionRehydration } from '@/app-shell/window-ownership/window-ownership-move-in-apply'
import { BrowserClientPageRetainedRegistry } from '@/components/browser-pane/host-guest/client-pages/browser-client-page-retained-registry'
import { useAppStore } from '@/store/index'
import { annotateBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  CLIENT_HOSTED_PAGE_RESTART_WINDOW_MS,
  resetClientHostedPageRestartTelemetryForTests,
  useClientHostedPageRestartVerdict
} from './client-hosted-page-restart-telemetry'

const m = vi.hoisted(() => ({ outcomes: new Array<string>() }))
vi.mock('./remote-outcome-telemetry', () => ({
  observeRemoteOutcome: (key: string) => m.outcomes.push(key)
}))
vi.mock('@/runtime/browser/client-hosting/restored-client-hosted-browser-host-attach', () => ({
  ensureBrowserClientHostOnRuntimeContact: vi.fn(async () => {}),
  ensureBrowserClientHostsForRestoredPages: vi.fn(async () => {}),
  reclaimBrowserClientHostOnFirstContact: vi.fn()
}))

const [ENV, WS, TAB, PAGE] = ['env-1', 'repo::/ws', 'btab-1', 'page-1']
const OWN_HOST = 'desktop-own'
const statusOf = (runtimeId: string) => ({
  status: {
    runtimeId,
    rendererGraphEpoch: 0,
    graphStatus: 'ready' as const,
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0
  },
  checkedAt: 1
})
const placedHandle = (pageId = PAGE) => ({
  environmentId: ENV,
  remotePageId: pageId,
  placedHere: true as const,
  placement: {
    kind: 'client' as const,
    browserHostClientId: OWN_HOST,
    browserHostGeneration: 1,
    pageHostGeneration: 2
  }
})
const pageRecord = (id = PAGE) => ({
  id,
  workspaceId: TAB,
  worktreeId: WS,
  url: 'http://127.0.0.1:4123/app',
  title: 'App',
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null,
  createdAt: 1,
  browserRuntimeEnvironmentId: ENV,
  remoteBrowserPageId: id,
  remoteBrowserPageClientHosted: true,
  remoteBrowserPagePlacedHere: true
})
const sessionFor = (id = PAGE): WorkspaceSessionState =>
  ({
    activeWorktreeId: WS,
    activeTabType: 'browser',
    activeTabTypeByWorktree: { [WS]: 'browser' },
    activeBrowserTabIdByWorktree: { [WS]: TAB },
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    openFilesByWorktree: {},
    browserTabsByWorktree: {
      [WS]: [
        {
          id: TAB,
          worktreeId: WS,
          url: 'http://127.0.0.1:4123/app',
          title: 'App',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 1,
          activePageId: id,
          pageIds: [id],
          browserRuntimeEnvironmentId: ENV
        }
      ]
    },
    browserPagesByWorkspace: { [TAB]: [pageRecord(id)] }
  }) as unknown as WorkspaceSessionState

type VerdictProps = Parameters<typeof useClientHostedPageRestartVerdict>[0]
const setHandles = (handles: Record<string, RemoteBrowserPageHandle>) => {
  const previous = Object.keys(useAppStore.getState().remoteBrowserPageHandlesByPageId)
  const changed = [...new Set([...previous, ...Object.keys(handles)])]
  useAppStore.setState({
    remoteBrowserPageHandlesByPageId: annotateBrowserPageHandles(handles, changed)
  })
}
const baseProps = (overrides: Partial<VerdictProps> = {}): VerdictProps => ({
  browserPageId: PAGE,
  environmentReachable: true,
  isActive: true,
  unavailable: false,
  loading: false,
  suppressAttachment: false,
  hasLoadError: false,
  placementPending: false,
  ownedInitialization: false,
  isPageOpen: () =>
    Boolean(useAppStore.getState().browserPagesByWorkspace[TAB]?.some((p) => p.id === PAGE)),
  isRestoredFromSession: () =>
    useAppStore.getState().remoteBrowserPageHandlesByPageId[PAGE]?.restoredFromSession === true,
  ...overrides
})
const mountVerdict = (overrides: Partial<VerdictProps> = {}) =>
  renderHook((props: VerdictProps) => useClientHostedPageRestartVerdict(props), {
    initialProps: baseProps(overrides)
  })
const triggerServerRestart = (nextRuntimeId: string) =>
  act(() => {
    useAppStore.getState().setRuntimeEnvironmentStatus(ENV, statusOf(nextRuntimeId))
  })
const hydrateStartup = (
  windowKind: 'main' | 'workspace' = 'main',
  navType: 'navigate' | 'reload' = 'navigate',
  session = sessionFor()
) => {
  vi.stubGlobal('window', {
    sessionStorage: window.sessionStorage,
    api: {
      ownership: { windowKey: windowKind === 'main' ? 'main' : 'win-2', windowKind },
      browser: { readClientHostId: () => OWN_HOST }
    }
  })
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
    { type: navType } as unknown as PerformanceEntry
  ])
  const s = useAppStore.getState()
  hydrateStartupSessionStores(
    {
      hydrateWorkspaceSession: () => {},
      hydrateTabsSession: () => {},
      hydrateEditorSession: () => {},
      hydrateBrowserSession: s.hydrateBrowserSession
    } as unknown as Parameters<typeof hydrateStartupSessionStores>[0],
    {
      session,
      runtimeHostIdByWorkspaceSessionKey: {},
      contestedHostWorkspaceSessions: {},
      contestedPrimaryHostBySessionKey: {},
      serverSavedTerminalKeys: new Set(),
      hydratedRuntimeSessionHostIds: []
    },
    { startHydratedWorkspaceLayoutStreams: () => {} } as Parameters<
      typeof hydrateStartupSessionStores
    >[2]
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  m.outcomes.length = 0
  resetClientHostedPageRestartTelemetryForTests()
  useAppStore.setState({
    worktreesByRepo: { repo: [{ id: WS, repoId: 'repo', path: '/ws', branch: 'main' } as never] },
    browserPagesByWorkspace: { [TAB]: [pageRecord()] },
    runtimeStatusByEnvironmentId: new Map([[ENV, statusOf('rt-1')]])
  })
  setHandles({ [PAGE]: placedHandle() })
  vi.stubGlobal('api', { browser: { readClientHostId: () => OWN_HOST } })
})

afterEach(() => {
  cleanup()
  resetClientHostedPageRestartTelemetryForTests()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('client-hosted page restart outcomes', () => {
  it('records restart_ok on server restart and desktop restart, and keeps hidden/unmounted open pages waiting', () => {
    const h = mountVerdict()
    act(() => h.result.current.noteDocumentLoaded(true))
    triggerServerRestart('rt-2')
    // Hidden pauses the 45 s clock without settling.
    h.rerender(baseProps({ isActive: false }))
    act(() => vi.advanceTimersByTime(CLIENT_HOSTED_PAGE_RESTART_WINDOW_MS))
    expect(m.outcomes).toEqual([])
    // Unmounting while still open in the store also leaves it pending.
    h.unmount()
    expect(m.outcomes).toEqual([])
    const h2 = mountVerdict()
    act(() => h2.result.current.noteDocumentLoaded(true))
    act(() => vi.advanceTimersByTime(CLIENT_HOSTED_PAGE_RESTART_WINDOW_MS))
    expect(m.outcomes).toEqual(['client_hosted_page_restart_ok'])
    h2.unmount()

    // Desktop restart arms restored client-hosted pages on main window cold launch.
    m.outcomes.length = 0
    resetClientHostedPageRestartTelemetryForTests()
    useAppStore.setState({
      browserPagesByWorkspace: {},
      runtimeStatusByEnvironmentId: new Map([[ENV, statusOf('rt-2')]])
    })
    setHandles({})
    hydrateStartup('main', 'navigate')
    const h3 = mountVerdict()
    act(() => h3.result.current.noteDocumentLoaded(true))
    act(() => vi.advanceTimersByTime(CLIENT_HOSTED_PAGE_RESTART_WINDOW_MS))
    expect(m.outcomes).toEqual(['client_hosted_page_restart_ok'])
    h3.unmount()

    // Frame-drawn desktop restart: saved tab has clientHost.browserHostClientId === OWN_HOST without remoteBrowserPageId.
    m.outcomes.length = 0
    resetClientHostedPageRestartTelemetryForTests()
    useAppStore.setState({ browserPagesByWorkspace: {} })
    setHandles({})
    const frameSession = sessionFor()
    frameSession.browserTabsByWorktree![WS]![0] = {
      ...frameSession.browserTabsByWorktree![WS]![0]!,
      clientHost: { browserHostClientId: OWN_HOST, pairedDeviceId: 'dev-1', savedAt: 1 }
    }
    const {
      remoteBrowserPageId: _r,
      remoteBrowserPageClientHosted: _c,
      remoteBrowserPagePlacedHere: _p,
      ...framePage
    } = pageRecord()
    frameSession.browserPagesByWorkspace![TAB] = [framePage]
    hydrateStartup('main', 'navigate', frameSession)
    const h4 = mountVerdict()
    act(() => h4.result.current.noteDocumentLoaded(true))
    act(() => vi.advanceTimersByTime(CLIENT_HOSTED_PAGE_RESTART_WINDOW_MS))
    expect(m.outcomes).toEqual(['client_hosted_page_restart_ok'])
  })

  it('records unavailable, stopped website (not_loaded), early close/reload symmetry, and guest crash', () => {
    // Unavailable at 45 s deadline (including restored page still missing placement).
    resetClientHostedPageRestartTelemetryForTests()
    useAppStore.setState({
      browserPagesByWorkspace: {},
      runtimeStatusByEnvironmentId: new Map([[ENV, statusOf('rt-1')]])
    })
    setHandles({})
    hydrateStartup('main', 'navigate')
    const unavail = mountVerdict({ placementPending: true, unavailable: false })
    act(() => vi.advanceTimersByTime(CLIENT_HOSTED_PAGE_RESTART_WINDOW_MS))
    expect(m.outcomes).toEqual(['client_hosted_page_restart_unavailable'])
    unavail.unmount()

    // Closing while unavailable notice shows -> restart_unavailable.
    m.outcomes.length = 0
    useAppStore.setState({ browserPagesByWorkspace: { [TAB]: [pageRecord()] } })
    setHandles({ [PAGE]: placedHandle() })
    const closeNotice = mountVerdict({ unavailable: true })
    triggerServerRestart('rt-2')
    useAppStore.setState({ browserPagesByWorkspace: {} })
    closeNotice.unmount()
    expect(m.outcomes).toEqual(['client_hosted_page_restart_unavailable'])

    // Reloading while unavailable notice shows -> restart_unavailable.
    m.outcomes.length = 0
    useAppStore.setState({ browserPagesByWorkspace: { [TAB]: [pageRecord()] } })
    const reloadNotice = mountVerdict({ unavailable: true })
    triggerServerRestart('rt-3')
    act(() => reloadNotice.result.current.noteReload())
    expect(m.outcomes).toEqual(['client_hosted_page_restart_unavailable'])
    reloadNotice.unmount()

    // Closing or reloading after requested page loaded (before 45 s) -> restart_ok.
    m.outcomes.length = 0
    const earlyOk = mountVerdict()
    act(() => earlyOk.result.current.noteDocumentLoaded(true))
    triggerServerRestart('rt-4')
    act(() => earlyOk.result.current.noteReload())
    expect(m.outcomes).toEqual(['client_hosted_page_restart_ok'])
    earlyOk.unmount()

    // Closing before 45 s when neither loaded nor unavailable -> restart_ended.
    m.outcomes.length = 0
    const earlyEnd = mountVerdict({ loading: true })
    triggerServerRestart('rt-5')
    useAppStore.setState({ browserPagesByWorkspace: {} })
    earlyEnd.unmount()
    expect(m.outcomes).toEqual(['client_hosted_page_restart_ended'])

    // Stopped website (loadError, no unavailable notice) at 45 s -> restart_not_loaded.
    m.outcomes.length = 0
    useAppStore.setState({ browserPagesByWorkspace: { [TAB]: [pageRecord()] } })
    const stoppedSite = mountVerdict({ hasLoadError: true })
    triggerServerRestart('rt-6')
    act(() => vi.advanceTimersByTime(CLIENT_HOSTED_PAGE_RESTART_WINDOW_MS))
    expect(m.outcomes).toEqual(['client_hosted_page_restart_not_loaded'])
    stoppedSite.unmount()

    // Guest crash during restart -> restart_ended (and outside restart -> counts nothing).
    m.outcomes.length = 0
    let createdWebview: HTMLElement | null = null
    const registry = new BrowserClientPageRetainedRegistry({
      document,
      createWebview: () => {
        const el = document.createElement('div') as unknown as Electron.WebviewTag
        el.getWebContentsId = () => 77
        createdWebview = el
        return el
      }
    })
    const crashMount = registry.mountPage({
      browserPageId: PAGE,
      pageHostGeneration: 2,
      partition: 'persist:test'
    })
    crashMount.catch(() => {})
    triggerServerRestart('rt-7')
    createdWebview!.dispatchEvent(new Event('render-process-gone'))
    expect(m.outcomes).toEqual(['client_hosted_page_restart_ended'])
    // Crash outside any restart counts nothing.
    m.outcomes.length = 0
    const crashMount2 = registry.mountPage({
      browserPageId: 'page-other',
      pageHostGeneration: 1,
      partition: 'persist:test'
    })
    crashMount2.catch(() => {})
    createdWebview!.dispatchEvent(new Event('render-process-gone'))
    expect(m.outcomes).toEqual([])
    registry.dispose()
  })

  it('counts nothing on plain reconnect, window reload, or workspace moved to another window', () => {
    const h = mountVerdict()
    act(() => h.result.current.noteDocumentLoaded(true))
    // Plain reconnect (drop to null, return with same runtimeId 'rt-1').
    act(() => {
      useAppStore.getState().setRuntimeEnvironmentStatus(ENV, { status: null, checkedAt: 2 })
      useAppStore.getState().setRuntimeEnvironmentStatus(ENV, statusOf('rt-1'))
    })
    act(() => vi.advanceTimersByTime(CLIENT_HOSTED_PAGE_RESTART_WINDOW_MS))
    expect(m.outcomes).toEqual([])
    h.unmount()

    // Window reload (navigation type 'reload').
    resetClientHostedPageRestartTelemetryForTests()
    useAppStore.setState({ browserPagesByWorkspace: {} })
    setHandles({})
    hydrateStartup('main', 'reload')
    const reloaded = mountVerdict()
    act(() => reloaded.result.current.noteDocumentLoaded(true))
    act(() => vi.advanceTimersByTime(CLIENT_HOSTED_PAGE_RESTART_WINDOW_MS))
    expect(m.outcomes).toEqual([])
    reloaded.unmount()

    // Workspace moved to a new secondary window (windowKind 'workspace').
    resetClientHostedPageRestartTelemetryForTests()
    useAppStore.setState({ browserPagesByWorkspace: {} })
    setHandles({})
    hydrateStartup('workspace', 'navigate')
    const movedNew = mountVerdict()
    act(() => movedNew.result.current.noteDocumentLoaded(true))
    act(() => vi.advanceTimersByTime(CLIENT_HOSTED_PAGE_RESTART_WINDOW_MS))
    expect(m.outcomes).toEqual([])
    movedNew.unmount()

    // Workspace moved into an existing window via applyMovedInSessionRehydration.
    resetClientHostedPageRestartTelemetryForTests()
    useAppStore.setState({ browserPagesByWorkspace: {} })
    setHandles({})
    applyMovedInSessionRehydration({
      store: useAppStore,
      isRuntimePartition: true,
      snapshot: { claims: [], ownerByWorkspace: {}, splitByWorkspace: {} } as never,
      entries: [],
      stillOwned: [WS],
      session: sessionFor()
    })
    const movedExisting = mountVerdict()
    act(() => movedExisting.result.current.noteDocumentLoaded(true))
    act(() => vi.advanceTimersByTime(CLIENT_HOSTED_PAGE_RESTART_WINDOW_MS))
    expect(m.outcomes).toEqual([])
    movedExisting.unmount()
  })
})
