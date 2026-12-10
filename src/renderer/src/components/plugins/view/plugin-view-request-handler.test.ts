import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pluginPanelTabKey } from '../../../../../shared/plugins/frames/plugin-tab-key'
import {
  PLUGIN_VIEW_NO_WORKSPACE_CODE,
  PLUGIN_VIEW_NOT_SHOWN_CODE,
  type PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import type { ActiveRightSidebarTab } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { resolveRightSidebarEffectiveTab } from '@/components/right-sidebar/activity-bar/right-sidebar-effective-tab'
import { useAppStore } from '@/store/index'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import * as panelSettle from './plugin-view-panel-settle'
import { handlePluginViewRequest, PLUGIN_PANEL_SHOW_WAIT_MS } from './plugin-view-request-handler'

const PLUGIN_KEY = 'local.sample'
const PANEL_1 = 'panel-one'
const PANEL_2 = 'panel-two'
const TAB_P1 = pluginPanelTabKey(PLUGIN_KEY, PANEL_1)
const TAB_P2 = pluginPanelTabKey(PLUGIN_KEY, PANEL_2)

function makePluginEntry(): PluginHostListEntry {
  return {
    pluginKey: PLUGIN_KEY,
    consentFingerprint: null,
    name: 'Sample Plugin',
    version: '1.0.0',
    publisher: 'local',
    status: 'running',
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    capabilities: [],
    panels: [
      {
        id: PANEL_1,
        tabKey: TAB_P1,
        title: 'Panel One'
      },
      {
        id: PANEL_2,
        tabKey: TAB_P2,
        title: 'Panel Two'
      }
    ],
    commands: [],
    hasWorker: false,
    restarts: 0
  }
}

function openPanelRequest(
  requestId: string,
  panelId = PANEL_1,
  capture?: Extract<PluginViewRequest, { kind: 'open-panel' }>['capture']
): Extract<PluginViewRequest, { kind: 'open-panel' }> {
  return {
    requestId,
    kind: 'open-panel',
    pluginKey: PLUGIN_KEY,
    panelId,
    ...(capture ? { capture } : {})
  }
}

describe('handlePluginViewRequest open-panel', () => {
  const initialAppState = useAppStore.getInitialState()
  const originalSubscribe = useAppStore.subscribe
  let activeStoreSubscriptions = 0
  let handlerSubscriptions: (() => void)[] = []

  function trackStoreSubscriptions(): void {
    activeStoreSubscriptions = 0
    vi.spyOn(useAppStore, 'subscribe').mockImplementation((listener) => {
      activeStoreSubscriptions += 1
      let active = true
      const unsub = originalSubscribe(listener)
      return () => {
        if (active) {
          active = false
          activeStoreSubscriptions -= 1
        }
        unsub()
      }
    })
  }

  /** Subscribes directly on the underlying store so test routing does not skew handler leak counts. */
  function attachTestSidebarRouter(
    resolveForState: (
      state: ReturnType<typeof useAppStore.getState>
    ) => ActiveRightSidebarTab | null
  ): void {
    const unsub = originalSubscribe((next) => {
      const target = resolveForState(next)
      if (target !== next.rightSidebarEffectiveTab) {
        next.setRightSidebarEffectiveTab(target)
      }
    })
    handlerSubscriptions.push(unsub)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    handlerSubscriptions = []
    useAppStore.setState(initialAppState, true)
    usePluginPanelsStore.setState({
      plugins: [],
      panelErrors: {},
      fetchStatus: 'idle'
    })
    vi.stubGlobal('window', {
      api: {
        plugins: {
          list: vi.fn().mockResolvedValue([makePluginEntry()])
        }
      }
    })
    trackStoreSubscriptions()
  })

  afterEach(() => {
    for (const unsub of handlerSubscriptions) {
      unsub()
    }
    handlerSubscriptions = []
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    useAppStore.setState(initialAppState, true)
  })

  // V-01
  it('writes tab and returns ok once rightSidebarEffectiveTab matches on an open sidebar', async () => {
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: true,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'explorer'
    })
    attachTestSidebarRouter((state) =>
      state.rightSidebarOpen ? state.rightSidebarTab : state.rightSidebarEffectiveTab
    )

    const reply = await handlePluginViewRequest(openPanelRequest('req-v01'))

    expect(reply).toEqual({ requestId: 'req-v01', ok: true })
    expect(useAppStore.getState().rightSidebarTab).toBe(TAB_P1)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(useAppStore.getState().rightSidebarEffectiveTab).toBe(TAB_P1)
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  // V-02
  it('opens a closed right sidebar and returns ok once effective tab becomes target', async () => {
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'explorer'
    })
    attachTestSidebarRouter((state) =>
      state.rightSidebarOpen ? state.rightSidebarTab : 'explorer'
    )

    const reply = await handlePluginViewRequest(openPanelRequest('req-v02'))

    expect(reply).toEqual({ requestId: 'req-v02', ok: true })
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(useAppStore.getState().rightSidebarEffectiveTab).toBe(TAB_P1)
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  // V-03
  it('waits when rightSidebarEffectiveTab updates after 100ms instead of failing early', async () => {
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: true,
      rightSidebarTab: 'bot-activity',
      rightSidebarEffectiveTab: 'bot-activity'
    })

    let settled = false
    const pending = handlePluginViewRequest(openPanelRequest('req-v03')).then((reply) => {
      settled = true
      return reply
    })

    await vi.advanceTimersByTimeAsync(99)
    expect(settled).toBe(false)
    expect(activeStoreSubscriptions).toBe(1)

    useAppStore.getState().setRightSidebarEffectiveTab(TAB_P1)
    const reply = await pending

    expect(reply).toEqual({ requestId: 'req-v03', ok: true })
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  // V-04
  it.each([
    { label: 'open', initialOpen: true },
    { label: 'closed', initialOpen: false }
  ])(
    'returns not_shown at PLUGIN_PANEL_SHOW_WAIT_MS and restores tab & sidebar state when filtered (initially $label)',
    async ({ initialOpen }) => {
      useAppStore.setState({
        activeView: 'terminal',
        activeWorktreeId: 'folder:group-1',
        rightSidebarOpen: initialOpen,
        rightSidebarTab: 'explorer',
        rightSidebarEffectiveTab: 'bot-activity'
      })

      let settled = false
      const pending = handlePluginViewRequest(openPanelRequest(`req-v04-${initialOpen}`)).then(
        (reply) => {
          settled = true
          return reply
        }
      )

      await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS - 1)
      expect(settled).toBe(false)

      await vi.advanceTimersByTimeAsync(1)
      const reply = await pending

      expect(PLUGIN_PANEL_SHOW_WAIT_MS).toBe(1_000)
      expect(reply).toEqual({
        requestId: `req-v04-${initialOpen}`,
        ok: false,
        code: PLUGIN_VIEW_NOT_SHOWN_CODE,
        message: 'This page does not show plugin panels.'
      })
      expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
      expect(useAppStore.getState().rightSidebarOpen).toBe(initialOpen)
      expect(activeStoreSubscriptions).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  // V-05
  it('returns no_workspace and does not write tab when no workspace view or active workspace exists', async () => {
    useAppStore.setState({
      activeView: 'tasks',
      activeWorktreeId: null,
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: null
    })

    const reply = await handlePluginViewRequest(openPanelRequest('req-v05-view'))

    expect(reply).toMatchObject({
      requestId: 'req-v05-view',
      ok: false,
      code: PLUGIN_VIEW_NO_WORKSPACE_CODE
    })
    expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)

    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: null,
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer'
    })

    const noWtReply = await handlePluginViewRequest(openPanelRequest('req-v05-wt'))
    expect(noWtReply).toMatchObject({
      requestId: 'req-v05-wt',
      ok: false,
      code: PLUGIN_VIEW_NO_WORKSPACE_CODE
    })
    expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
  })

  // V-05b
  it('leaves Settings, waits for mounted sidebar effective tab to match, and returns ok', async () => {
    useAppStore.setState({
      activeView: 'settings',
      previousViewBeforeSettings: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: null
    })

    const pending = handlePluginViewRequest(openPanelRequest('req-v05b'))
    await vi.advanceTimersByTimeAsync(50)
    expect(useAppStore.getState().activeView).toBe('terminal')

    // Simulate RightSidebar mounting after Settings closes and resolving the requested plugin tab.
    useAppStore.getState().setRightSidebarEffectiveTab(TAB_P1)
    const reply = await pending

    expect(reply).toEqual({ requestId: 'req-v05b', ok: true })
    expect(useAppStore.getState().activeView).toBe('terminal')
    expect(useAppStore.getState().rightSidebarTab).toBe(TAB_P1)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  // V-05c
  it('returns not_shown from Settings when filtered, restores tab & sidebar open, and does not return to Settings', async () => {
    useAppStore.setState({
      activeView: 'settings',
      previousViewBeforeSettings: 'terminal',
      activeWorktreeId: 'folder:group-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: null
    })

    const pending = handlePluginViewRequest(openPanelRequest('req-v05c'))
    await vi.advanceTimersByTimeAsync(50)
    useAppStore.getState().setRightSidebarEffectiveTab('bot-activity')

    await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS)
    const reply = await pending

    expect(reply).toEqual({
      requestId: 'req-v05c',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE,
      message: 'This page does not show plugin panels.'
    })
    expect(useAppStore.getState().activeView).toBe('terminal')
    expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  // V-06
  it('leaves no stale plugin tab for a regular workspace or group memory after not_shown rollback', async () => {
    const rememberedFolderTabByKey: Record<string, ActiveRightSidebarTab> = {}
    const groupVisible = [{ id: 'bot-activity' as const }]
    const regularVisible = [
      { id: 'explorer' as const },
      { id: 'source-control' as const },
      { id: TAB_P1 }
    ]

    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'folder:group-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'bot-activity'
    })
    attachTestSidebarRouter((state) => {
      if (state.activeWorktreeId === 'folder:group-1') {
        const effective = resolveRightSidebarEffectiveTab({
          normalizedActiveTab: state.rightSidebarTab,
          visibleItems: groupVisible,
          activeFolderWorkspaceKey: 'folder:group-1',
          rememberedFolderTab: rememberedFolderTabByKey['folder:group-1'] ?? null,
          leadWithFirstTab: true
        })
        rememberedFolderTabByKey['folder:group-1'] = effective
        return effective
      }
      return resolveRightSidebarEffectiveTab({
        normalizedActiveTab: state.rightSidebarTab,
        visibleItems: regularVisible,
        activeFolderWorkspaceKey: null,
        rememberedFolderTab: null,
        leadWithFirstTab: false
      })
    })

    const pending = handlePluginViewRequest(openPanelRequest('req-v06'))
    await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS)
    const reply = await pending

    expect(reply).toMatchObject({ ok: false, code: PLUGIN_VIEW_NOT_SHOWN_CODE })
    expect(rememberedFolderTabByKey['folder:group-1']).not.toBe(TAB_P1)

    useAppStore.setState({ activeWorktreeId: 'wt-regular', rightSidebarOpen: true })
    expect(useAppStore.getState().rightSidebarEffectiveTab).toBe('explorer')
    expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  // V-07
  it('ends wait promptly, restores state, and cleans up on workspace switch, sidebar unmount, or abort', async () => {
    // Workspace switch during wait
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'bot-activity'
    })
    const switchPending = handlePluginViewRequest(openPanelRequest('req-v07-switch'))
    await vi.advanceTimersByTimeAsync(50)
    expect(activeStoreSubscriptions).toBe(1)

    useAppStore.setState({ activeWorktreeId: 'wt-2' })
    const switchReply = await switchPending

    expect(switchReply).toMatchObject({
      requestId: 'req-v07-switch',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE
    })
    expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)

    // Sidebar unmount (effective tab clears to null) during wait
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: true,
      rightSidebarTab: 'bot-activity',
      rightSidebarEffectiveTab: 'bot-activity'
    })
    const unmountPending = handlePluginViewRequest(openPanelRequest('req-v07-unmount'))
    await vi.advanceTimersByTimeAsync(50)
    expect(activeStoreSubscriptions).toBe(1)

    useAppStore.getState().setRightSidebarEffectiveTab(null)
    const unmountReply = await unmountPending

    expect(unmountReply).toMatchObject({
      requestId: 'req-v07-unmount',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE
    })
    expect(useAppStore.getState().rightSidebarTab).toBe('bot-activity')
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)

    // Explicit AbortSignal abort during wait
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'bot-activity'
    })
    const controller = new AbortController()
    const abortPending = handlePluginViewRequest(openPanelRequest('req-v07-abort'), {
      signal: controller.signal
    })
    await vi.advanceTimersByTimeAsync(50)
    expect(activeStoreSubscriptions).toBe(1)

    controller.abort()
    const abortReply = await abortPending

    expect(abortReply).toMatchObject({
      requestId: 'req-v07-abort',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE
    })
    expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  // V-08
  it('handles concurrent openPanel(P1) then openPanel(P2) without clobbering P2 or hanging', async () => {
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'bot-activity'
    })

    const first = handlePluginViewRequest(openPanelRequest('req-v08-p1', PANEL_1))
    await vi.advanceTimersByTimeAsync(50)
    const second = handlePluginViewRequest(openPanelRequest('req-v08-p2', PANEL_2))
    await vi.advanceTimersByTimeAsync(50)

    useAppStore.getState().setRightSidebarEffectiveTab(TAB_P2)

    const [firstReply, secondReply] = await Promise.all([first, second])
    expect(firstReply).toMatchObject({
      requestId: 'req-v08-p1',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE
    })
    expect(secondReply).toEqual({ requestId: 'req-v08-p2', ok: true })
    expect(useAppStore.getState().rightSidebarTab).toBe(TAB_P2)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)

    // When both concurrent calls are filtered, rollback still restores the original pre-call state.
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'bot-activity'
    })
    const third = handlePluginViewRequest(openPanelRequest('req-v08-both-1', PANEL_1))
    await vi.advanceTimersByTimeAsync(50)
    const fourth = handlePluginViewRequest(openPanelRequest('req-v08-both-2', PANEL_2))
    await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS)

    const [thirdReply, fourthReply] = await Promise.all([third, fourth])
    expect(thirdReply).toMatchObject({ ok: false, code: PLUGIN_VIEW_NOT_SHOWN_CODE })
    expect(fourthReply).toMatchObject({ ok: false, code: PLUGIN_VIEW_NOT_SHOWN_CODE })
    expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  // V-09
  it('returns not_shown on plugin shot without entering the 15-second draw wait (both ifShown and normal)', async () => {
    const drawSpy = vi.spyOn(panelSettle, 'waitForPluginPanelDraw')

    // With ifShown: stored tab is P1, effective tab is bot-home -> immediate not_shown
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'folder:group-1',
      rightSidebarOpen: true,
      rightSidebarTab: TAB_P1,
      rightSidebarEffectiveTab: 'bot-activity'
    })
    const ifShownReply = await handlePluginViewRequest(
      openPanelRequest('req-v09-if-shown', PANEL_1, {
        guestRevision: null,
        ifShown: true,
        timeoutMs: 15_000
      })
    )
    expect(ifShownReply).toEqual({
      requestId: 'req-v09-if-shown',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE,
      message: 'the right sidebar shows another tab'
    })
    expect(drawSpy).not.toHaveBeenCalled()
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)

    // Without ifShown: fails at PLUGIN_PANEL_SHOW_WAIT_MS (1s), never waits 15s for draw
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'folder:group-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'bot-activity'
    })
    const shotPending = handlePluginViewRequest(
      openPanelRequest('req-v09-shot', PANEL_1, {
        guestRevision: null,
        timeoutMs: 15_000
      })
    )
    await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS)
    const shotReply = await shotPending

    expect(shotReply).toEqual({
      requestId: 'req-v09-shot',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE,
      message: 'This page does not show plugin panels.'
    })
    expect(drawSpy).not.toHaveBeenCalled()
    expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  // V-14
  it('returns ok promptly on both a single bot page and a regular workspace when effective tab matches', async () => {
    attachTestSidebarRouter((state) => {
      if (!state.rightSidebarOpen) {
        return state.rightSidebarEffectiveTab
      }
      if (state.activeWorktreeId === 'folder:bot-1') {
        return resolveRightSidebarEffectiveTab({
          normalizedActiveTab: state.rightSidebarTab,
          visibleItems: [{ id: 'bot-activity' }, { id: TAB_P1 }],
          activeFolderWorkspaceKey: 'folder:bot-1',
          rememberedFolderTab: state.rightSidebarTab,
          leadWithFirstTab: true
        })
      }
      return resolveRightSidebarEffectiveTab({
        normalizedActiveTab: state.rightSidebarTab,
        visibleItems: [{ id: 'explorer' }, { id: TAB_P1 }],
        activeFolderWorkspaceKey: null,
        rememberedFolderTab: null,
        leadWithFirstTab: false
      })
    })

    // Single bot page
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'folder:bot-1',
      rightSidebarOpen: true,
      rightSidebarTab: 'bot-activity',
      rightSidebarEffectiveTab: 'bot-activity'
    })
    const botReply = await handlePluginViewRequest(openPanelRequest('req-v14-bot'))
    expect(botReply).toEqual({ requestId: 'req-v14-bot', ok: true })
    expect(useAppStore.getState().rightSidebarEffectiveTab).toBe(TAB_P1)
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)

    // Regular workspace
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-regular',
      rightSidebarOpen: true,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'explorer'
    })
    const workspaceReply = await handlePluginViewRequest(openPanelRequest('req-v14-ws'))
    expect(workspaceReply).toEqual({ requestId: 'req-v14-ws', ok: true })
    expect(useAppStore.getState().rightSidebarEffectiveTab).toBe(TAB_P1)
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not overwrite a user tab switch made during the openPanel wait on not_shown', async () => {
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'folder:group-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'bot-activity'
    })

    const pending = handlePluginViewRequest(openPanelRequest('req-user-switch'))
    await vi.advanceTimersByTimeAsync(100)
    expect(useAppStore.getState().rightSidebarTab).toBe(TAB_P1)

    // User clicks another tab during the 1s wait.
    useAppStore.getState().setRightSidebarTab('source-control')
    useAppStore.getState().setRightSidebarEffectiveTab('source-control')

    await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS)
    const reply = await pending

    expect(reply).toEqual({
      requestId: 'req-user-switch',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE,
      message: 'This page does not show plugin panels.'
    })
    expect(useAppStore.getState().rightSidebarTab).toBe('source-control')
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('replaces inherited rollback snapshot when the user switches tabs between overlapping openPanel calls', async () => {
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'folder:group-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'bot-activity'
    })

    const first = handlePluginViewRequest(openPanelRequest('req-overlap-1', PANEL_1))
    await vi.advanceTimersByTimeAsync(50)

    useAppStore.getState().setRightSidebarTab('source-control')
    useAppStore.getState().setRightSidebarOpen(true)

    const second = handlePluginViewRequest(openPanelRequest('req-overlap-2', PANEL_2))
    await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS)

    const [firstReply, secondReply] = await Promise.all([first, second])
    expect(firstReply).toMatchObject({ ok: false, code: PLUGIN_VIEW_NOT_SHOWN_CODE })
    expect(secondReply).toMatchObject({ ok: false, code: PLUGIN_VIEW_NOT_SHOWN_CODE })
    expect(useAppStore.getState().rightSidebarTab).toBe('source-control')
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the right sidebar closed when the user closes it during openPanel wait', async () => {
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'folder:group-1',
      rightSidebarOpen: true,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'bot-activity'
    })

    const pending = handlePluginViewRequest(openPanelRequest('req-close-during-wait', PANEL_1))
    await vi.advanceTimersByTimeAsync(50)
    expect(activeStoreSubscriptions).toBe(1)

    useAppStore.getState().setRightSidebarOpen(false)
    const reply = await pending

    expect(reply).toEqual({
      requestId: 'req-close-during-wait',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE,
      message: 'This page does not show plugin panels.'
    })
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
    expect(activeStoreSubscriptions).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})
