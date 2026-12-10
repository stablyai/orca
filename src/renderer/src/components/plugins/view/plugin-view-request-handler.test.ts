import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pluginPanelTabKey } from '../../../../../shared/plugins/frames/plugin-tab-key'
import {
  PLUGIN_VIEW_NOT_SHOWN_CODE,
  type PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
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
      { id: PANEL_1, tabKey: TAB_P1, title: 'Panel One' },
      { id: PANEL_2, tabKey: TAB_P2, title: 'Panel Two' }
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

  beforeEach(() => {
    vi.useFakeTimers()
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
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    useAppStore.setState(initialAppState, true)
  })

  it('opens the sidebar, waits for rightSidebarEffectiveTab to match, and returns ok', async () => {
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'bot-activity',
      rightSidebarEffectiveTab: 'bot-activity'
    })

    let settled = false
    const pending = handlePluginViewRequest(openPanelRequest('req-ok')).then((reply) => {
      settled = true
      return reply
    })

    await vi.advanceTimersByTimeAsync(99)
    expect(settled).toBe(false)
    expect(useAppStore.getState().rightSidebarTab).toBe(TAB_P1)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)

    useAppStore.getState().setRightSidebarEffectiveTab(TAB_P1)
    const reply = await pending

    expect(reply).toEqual({ requestId: 'req-ok', ok: true })
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    { label: 'open', initialOpen: true },
    { label: 'closed', initialOpen: false }
  ])(
    'returns not_shown on timeout and restores tab & sidebar state when filtered (initially $label)',
    async ({ initialOpen }) => {
      useAppStore.setState({
        activeView: 'terminal',
        activeWorktreeId: 'folder:group-1',
        rightSidebarOpen: initialOpen,
        rightSidebarTab: 'explorer',
        rightSidebarEffectiveTab: 'bot-activity'
      })

      let settled = false
      const pending = handlePluginViewRequest(openPanelRequest(`req-timeout-${initialOpen}`)).then(
        (reply) => {
          settled = true
          return reply
        }
      )

      await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS - 1)
      expect(settled).toBe(false)

      await vi.advanceTimersByTimeAsync(1)
      const reply = await pending

      expect(reply).toEqual({
        requestId: `req-timeout-${initialOpen}`,
        ok: false,
        code: PLUGIN_VIEW_NOT_SHOWN_CODE,
        message: 'This page does not show plugin panels.'
      })
      expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
      expect(useAppStore.getState().rightSidebarOpen).toBe(initialOpen)
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it('leaves Settings, waits for mounted sidebar effective tab to match, and returns ok', async () => {
    useAppStore.setState({
      activeView: 'settings',
      previousViewBeforeSettings: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: null
    })

    const pending = handlePluginViewRequest(openPanelRequest('req-settings-ok'))
    await vi.advanceTimersByTimeAsync(50)
    expect(useAppStore.getState().activeView).toBe('terminal')

    useAppStore.getState().setRightSidebarEffectiveTab(TAB_P1)
    const reply = await pending

    expect(reply).toEqual({ requestId: 'req-settings-ok', ok: true })
    expect(useAppStore.getState().activeView).toBe('terminal')
    expect(useAppStore.getState().rightSidebarTab).toBe(TAB_P1)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('returns not_shown from Settings when filtered, restores tab & sidebar open, and does not return to Settings', async () => {
    useAppStore.setState({
      activeView: 'settings',
      previousViewBeforeSettings: 'terminal',
      activeWorktreeId: 'folder:group-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: null
    })

    const pending = handlePluginViewRequest(openPanelRequest('req-settings-fail'))
    await vi.advanceTimersByTimeAsync(50)
    useAppStore.getState().setRightSidebarEffectiveTab('bot-activity')

    await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS)
    const reply = await pending

    expect(reply).toEqual({
      requestId: 'req-settings-fail',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE,
      message: 'This page does not show plugin panels.'
    })
    expect(useAppStore.getState().activeView).toBe('terminal')
    expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ends wait promptly, restores state, and cleans up on workspace switch, sidebar unmount, or abort', async () => {
    // Workspace switch during wait
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'bot-activity'
    })
    const switchPending = handlePluginViewRequest(openPanelRequest('req-switch'))
    await vi.advanceTimersByTimeAsync(50)

    useAppStore.setState({ activeWorktreeId: 'wt-2' })
    const switchReply = await switchPending

    expect(switchReply).toMatchObject({
      requestId: 'req-switch',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE
    })
    expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(vi.getTimerCount()).toBe(0)

    // Sidebar unmount (effective tab clears to null) during wait
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: true,
      rightSidebarTab: 'bot-activity',
      rightSidebarEffectiveTab: 'bot-activity'
    })
    const unmountPending = handlePluginViewRequest(openPanelRequest('req-unmount'))
    await vi.advanceTimersByTimeAsync(50)

    useAppStore.getState().setRightSidebarEffectiveTab(null)
    const unmountReply = await unmountPending

    expect(unmountReply).toMatchObject({
      requestId: 'req-unmount',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE
    })
    expect(useAppStore.getState().rightSidebarTab).toBe('bot-activity')
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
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
    const abortPending = handlePluginViewRequest(openPanelRequest('req-abort'), {
      signal: controller.signal
    })
    await vi.advanceTimersByTimeAsync(50)

    controller.abort()
    const abortReply = await abortPending

    expect(abortReply).toMatchObject({
      requestId: 'req-abort',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE
    })
    expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('handles concurrent openPanel(P1) then openPanel(P2) without clobbering P2 or losing original rollback', async () => {
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'bot-activity'
    })

    const first = handlePluginViewRequest(openPanelRequest('req-c1', PANEL_1))
    await vi.advanceTimersByTimeAsync(50)
    const second = handlePluginViewRequest(openPanelRequest('req-c2', PANEL_2))
    await vi.advanceTimersByTimeAsync(50)

    useAppStore.getState().setRightSidebarEffectiveTab(TAB_P2)

    const [firstReply, secondReply] = await Promise.all([first, second])
    expect(firstReply).toMatchObject({
      requestId: 'req-c1',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE
    })
    expect(secondReply).toEqual({ requestId: 'req-c2', ok: true })
    expect(useAppStore.getState().rightSidebarTab).toBe(TAB_P2)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(vi.getTimerCount()).toBe(0)

    // When both concurrent calls are filtered, rollback still restores the original pre-call state.
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'bot-activity'
    })
    const third = handlePluginViewRequest(openPanelRequest('req-both-1', PANEL_1))
    await vi.advanceTimersByTimeAsync(50)
    const fourth = handlePluginViewRequest(openPanelRequest('req-both-2', PANEL_2))
    await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS)

    const [thirdReply, fourthReply] = await Promise.all([third, fourth])
    expect(thirdReply).toMatchObject({ ok: false, code: PLUGIN_VIEW_NOT_SHOWN_CODE })
    expect(fourthReply).toMatchObject({ ok: false, code: PLUGIN_VIEW_NOT_SHOWN_CODE })
    expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('returns not_shown on plugin shot without entering the draw wait (both ifShown and normal)', async () => {
    const drawSpy = vi.spyOn(panelSettle, 'waitForPluginPanelDraw')

    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'folder:group-1',
      rightSidebarOpen: true,
      rightSidebarTab: TAB_P1,
      rightSidebarEffectiveTab: 'bot-activity'
    })
    const ifShownReply = await handlePluginViewRequest(
      openPanelRequest('req-if-shown', PANEL_1, {
        guestRevision: null,
        ifShown: true,
        timeoutMs: 15_000
      })
    )
    expect(ifShownReply).toEqual({
      requestId: 'req-if-shown',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE,
      message: 'the right sidebar shows another tab'
    })
    expect(drawSpy).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)

    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'folder:group-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'bot-activity'
    })
    const shotPending = handlePluginViewRequest(
      openPanelRequest('req-shot', PANEL_1, {
        guestRevision: null,
        timeoutMs: 15_000
      })
    )
    await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS)
    const shotReply = await shotPending

    expect(shotReply).toEqual({
      requestId: 'req-shot',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE,
      message: 'This page does not show plugin panels.'
    })
    expect(drawSpy).not.toHaveBeenCalled()
    expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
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

    useAppStore.getState().setRightSidebarTab('source-control')
    useAppStore.getState().setRightSidebarEffectiveTab('source-control')

    const reply = await pending

    expect(reply).toEqual({
      requestId: 'req-user-switch',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE,
      message: 'This page does not show plugin panels.'
    })
    expect(useAppStore.getState().rightSidebarTab).toBe('source-control')
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('replaces inherited rollback snapshot when the user re-selects the same tab between overlapping openPanel calls', async () => {
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'folder:group-1',
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer',
      rightSidebarEffectiveTab: 'bot-activity'
    })

    let firstSettled = false
    const first = handlePluginViewRequest(openPanelRequest('req-overlap-1', PANEL_1)).then(
      (reply) => {
        firstSettled = true
        return reply
      }
    )
    await vi.advanceTimersByTimeAsync(50)
    const firstRouteRequestId = useAppStore.getState().rightSidebarRouteRequestId

    // User re-selects P1: advances routeRequestId while keeping tab=P1 and open=true, so P1 stays pending.
    useAppStore.getState().setRightSidebarTab(TAB_P1)
    await vi.advanceTimersByTimeAsync(50)
    expect(useAppStore.getState().rightSidebarRouteRequestId).toBeGreaterThan(firstRouteRequestId)
    expect(firstSettled).toBe(false)

    const second = handlePluginViewRequest(openPanelRequest('req-overlap-2', PANEL_2))
    await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS)

    const [firstReply, secondReply] = await Promise.all([first, second])
    expect(firstReply).toMatchObject({ ok: false, code: PLUGIN_VIEW_NOT_SHOWN_CODE })
    expect(secondReply).toMatchObject({ ok: false, code: PLUGIN_VIEW_NOT_SHOWN_CODE })
    expect(useAppStore.getState().rightSidebarTab).toBe(TAB_P1)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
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
    expect(vi.getTimerCount()).toBe(0)
  })
})
