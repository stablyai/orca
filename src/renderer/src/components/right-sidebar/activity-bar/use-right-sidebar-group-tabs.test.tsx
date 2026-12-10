// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PluginHostListEntry,
  PluginHostStatus
} from '../../../../../shared/plugins/plugin-list-entry'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { useAppStore } from '@/store/index'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { activityOrderForPage, arrangeActivityItems } from './activity-bar-arrangement'
import { useRightSidebarActivityItems } from './use-right-sidebar-activity-items'
import { useRightSidebarTabRouting } from './use-right-sidebar-tab-routing'

const GROUP_A_KEY = 'folder:group-a'
const GROUP_B_KEY = 'folder:group-b'
const BOT_A_KEY = 'folder:bot-a'
const REGULAR_WORKSPACE_KEY = 'repo-a::/tmp/workspace-a'
const REGULAR_FOLDER_KEY = 'folder:workspace-folder'

const PLUGIN_ONE_TAB = 'plugin:local.plugin-a/panel-1' as const
const PLUGIN_TWO_TAB = 'plugin:local.plugin-b/panel-2' as const

const botWorkspaceKeys = new Set<string>([BOT_A_KEY])
const groupWorkspaceKeys = new Set<string>([GROUP_A_KEY, GROUP_B_KEY])

vi.mock('../../bots/bot-workspace', () => ({
  useBotForWorkspace: (workspaceId: string | null) =>
    workspaceId && botWorkspaceKeys.has(workspaceId) ? { id: workspaceId } : null,
  useBotGroupForWorkspace: (workspaceId: string | null) =>
    workspaceId && groupWorkspaceKeys.has(workspaceId) ? { id: workspaceId } : null
}))

vi.mock('../../bots/use-bot-group-members', () => ({
  useBotGroupMembers: () => []
}))

vi.mock('../../bots/use-bot-now', () => ({
  useBotNow: () => ({ needs: [] }),
  useBotNeedsYouCount: () => 0
}))

vi.mock('../../bots/bot-needs-you-published', () => ({
  usePublishedBotsNeedsYou: () => 0
}))

vi.mock('@/runtime/teammate-view/teammate-view-owner', () => ({
  useCanViewTeammates: () => false
}))

vi.mock('@/lib/focused-chat-workers', () => ({
  useFocusedChatWorkers: () => ({ tab: null, target: { kind: 'local' }, workers: [] })
}))

function makePlugin(
  pluginKey: string,
  name: string,
  panelId: string,
  panelTitle: string,
  tabKey: `plugin:${string}`,
  status: PluginHostStatus = 'running'
): PluginHostListEntry {
  return {
    pluginKey,
    consentFingerprint: null,
    name,
    version: '1.0.0',
    publisher: 'test',
    status,
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    capabilities: [],
    panels: [{ id: panelId, title: panelTitle, tabKey }],
    commands: [],
    hasWorker: false,
    restarts: 0
  }
}

function makeDefaultPlugins(
  statusOne: PluginHostStatus = 'running',
  statusTwo: PluginHostStatus = 'running'
): PluginHostListEntry[] {
  return [
    makePlugin('local.plugin-a', 'Plugin A', 'panel-1', 'Panel One', PLUGIN_ONE_TAB, statusOne),
    makePlugin('local.plugin-b', 'Plugin B', 'panel-2', 'Panel Two', PLUGIN_TWO_TAB, statusTwo)
  ]
}

function useRightSidebarPipeline() {
  const rightSidebarOpen = useAppStore((s) => s.rightSidebarOpen)
  const order = useAppStore((s) => s.activityBarOrder)
  const botOrder = useAppStore((s) => s.activityBarBotOrder)
  const activity = useRightSidebarActivityItems({ rightSidebarOpen })
  const routing = useRightSidebarTabRouting({
    visibleItems: activity.visibleItems,
    activeFolderWorkspaceKey: activity.activeFolderWorkspaceKey,
    pluginSystemEnabled: activity.pluginSystemEnabled,
    pluginFetchStatus: activity.pluginFetchStatus,
    installedPluginTabKeys: activity.installedPluginTabKeys,
    isBotPage: activity.isBotPage
  })
  const orderedItems = arrangeActivityItems(
    activity.visibleItems,
    activityOrderForPage({ order, botOrder }, activity.isBotPage)
  )
  return { activity, routing, orderedItems }
}

beforeEach(() => {
  usePluginPanelsStore.getState().setPlugins(makeDefaultPlugins())
  useAppStore.setState({
    activeWorktreeId: GROUP_A_KEY,
    rightSidebarOpen: true,
    rightSidebarTab: 'explorer',
    rightSidebarEffectiveTab: null,
    activityBarOrder: [],
    activityBarBotOrder: [],
    activityBarHidden: [],
    settings: createGlobalSettingsFixture({ pluginSystemEnabled: true })
  })
})

afterEach(() => {
  cleanup()
  usePluginPanelsStore.getState().setPlugins([])
  useAppStore.setState({
    activeWorktreeId: null,
    rightSidebarOpen: false,
    rightSidebarTab: 'explorer',
    rightSidebarEffectiveTab: null,
    activityBarOrder: [],
    activityBarBotOrder: [],
    activityBarHidden: []
  })
})

describe('useRightSidebarActivityItems and useRightSidebarTabRouting for bot group homes', () => {
  it('T-01, T-02, T-03, T-05, T-06: computes group home tabs, isBotPage, and labeledTab for enabled/disabled/no plugins', () => {
    // T-01: no plugins -> only Home.
    usePluginPanelsStore.getState().setPlugins([])
    const { result, rerender } = renderHook(() => useRightSidebarPipeline())

    expect(result.current.activity.visibleItems.map((item) => item.id)).toEqual(['bot-activity'])
    expect(result.current.activity.isBotPage).toBe(true)
    expect(result.current.routing.effectiveTab).toBe('bot-activity')

    // T-02, T-05, T-06: P1 and P2 enabled -> Home leads unsorted visibleItems, plugins are labeledTab.
    act(() => {
      usePluginPanelsStore.getState().setPlugins(makeDefaultPlugins('running', 'running'))
    })
    rerender()

    expect(result.current.activity.visibleItems.map((item) => item.id)).toEqual([
      'bot-activity',
      PLUGIN_ONE_TAB,
      PLUGIN_TWO_TAB
    ])
    expect(result.current.activity.visibleItems.map((item) => item.labeledTab)).toEqual([
      true,
      true,
      true
    ])
    expect(result.current.activity.isBotPage).toBe(true)
    expect(result.current.routing.effectiveTab).toBe('bot-activity')

    // T-03: P2 disabled -> only Home and P1 remain.
    act(() => {
      usePluginPanelsStore.getState().setPlugins(makeDefaultPlugins('running', 'disabled'))
    })
    rerender()

    expect(result.current.activity.visibleItems.map((item) => item.id)).toEqual([
      'bot-activity',
      PLUGIN_ONE_TAB
    ])
  })

  it('T-07 & T-07b: shares bot-page drag order on group home while keeping default effective tab as Home', () => {
    useAppStore.setState({
      activeWorktreeId: GROUP_A_KEY,
      rightSidebarTab: PLUGIN_ONE_TAB,
      activityBarBotOrder: [PLUGIN_ONE_TAB, 'bot-activity', PLUGIN_TWO_TAB]
    })

    const { result } = renderHook(() => useRightSidebarPipeline())

    // Display order follows botOrder (P1 before Home), while unsorted availableItems still leads with Home.
    expect(result.current.orderedItems.map((item) => item.id)).toEqual([
      PLUGIN_ONE_TAB,
      'bot-activity',
      PLUGIN_TWO_TAB
    ])
    expect(result.current.activity.visibleItems.map((item) => item.id)).toEqual([
      'bot-activity',
      PLUGIN_ONE_TAB,
      PLUGIN_TWO_TAB
    ])
    expect(result.current.routing.effectiveTab).toBe('bot-activity')
  })

  it('T-08 & T-09: keeps single bot page and regular workspaces byte-for-byte consistent', () => {
    // T-08: single bot page.
    useAppStore.setState({ activeWorktreeId: BOT_A_KEY })
    const { result, rerender } = renderHook(() => useRightSidebarPipeline())

    expect(result.current.activity.isBotPage).toBe(true)
    expect(
      result.current.activity.visibleItems.map((item) => ({
        id: item.id,
        labeledTab: item.labeledTab === true
      }))
    ).toEqual([
      { id: 'bot-activity', labeledTab: true },
      { id: 'bot-connectors', labeledTab: true },
      { id: 'bot-chats', labeledTab: true },
      { id: 'explorer', labeledTab: true },
      { id: PLUGIN_ONE_TAB, labeledTab: true },
      { id: PLUGIN_TWO_TAB, labeledTab: true }
    ])

    // T-09: regular git workspace -> plugin labeledTab remains false, isBotPage false.
    act(() => {
      useAppStore.setState({ activeWorktreeId: REGULAR_WORKSPACE_KEY })
    })
    rerender()

    expect(result.current.activity.isBotPage).toBe(false)
    expect(
      result.current.activity.visibleItems.map((item) => ({
        id: item.id,
        labeledTab: item.labeledTab === true
      }))
    ).toEqual([
      { id: 'explorer', labeledTab: false },
      { id: 'vault', labeledTab: false },
      { id: 'source-control', labeledTab: false },
      { id: 'checks', labeledTab: false },
      { id: PLUGIN_ONE_TAB, labeledTab: false },
      { id: PLUGIN_TWO_TAB, labeledTab: false }
    ])

    // T-09 (folder workspace): regular folder workspace -> plugin labeledTab remains false, isBotPage false.
    act(() => {
      useAppStore.setState({ activeWorktreeId: REGULAR_FOLDER_KEY })
    })
    rerender()

    expect(result.current.activity.isBotPage).toBe(false)
    expect(
      result.current.activity.visibleItems.map((item) => ({
        id: item.id,
        labeledTab: item.labeledTab === true
      }))
    ).toEqual([
      { id: 'explorer', labeledTab: false },
      { id: 'vault', labeledTab: false },
      { id: 'workspaces', labeledTab: false },
      { id: 'pr-checks', labeledTab: false },
      { id: 'source-control', labeledTab: false },
      { id: PLUGIN_ONE_TAB, labeledTab: false },
      { id: PLUGIN_TWO_TAB, labeledTab: false }
    ])
  })

  it('T-11, T-12, T-13, T-14: defaults fresh group to Home, remembers clicks per group independently, and falls back to Home on disable', () => {
    // T-11: stored tab is P1 from elsewhere, fresh group G still lands on Home.
    useAppStore.setState({
      activeWorktreeId: GROUP_A_KEY,
      rightSidebarTab: PLUGIN_ONE_TAB
    })
    const { result, rerender } = renderHook(() => useRightSidebarPipeline())
    expect(result.current.routing.effectiveTab).toBe('bot-activity')

    // T-12: click P1 in G -> memorized.
    act(() => {
      result.current.routing.selectActivityTab(PLUGIN_ONE_TAB, false)
    })
    expect(result.current.routing.effectiveTab).toBe(PLUGIN_ONE_TAB)

    // T-13: switch to group H (no memory) -> Home; G and H are independent.
    act(() => {
      useAppStore.setState({ activeWorktreeId: GROUP_B_KEY })
    })
    rerender()
    expect(result.current.routing.effectiveTab).toBe('bot-activity')

    // Return to G -> memorized P1 is restored.
    act(() => {
      useAppStore.setState({ activeWorktreeId: GROUP_A_KEY })
    })
    rerender()
    expect(result.current.routing.effectiveTab).toBe(PLUGIN_ONE_TAB)

    // T-14: disable P1 while G remembers P1 -> falls back to Home cleanly.
    act(() => {
      usePluginPanelsStore.getState().setPlugins(makeDefaultPlugins('disabled', 'running'))
    })
    rerender()
    expect(result.current.activity.visibleItems.map((item) => item.id)).toEqual([
      'bot-activity',
      PLUGIN_TWO_TAB
    ])
    expect(result.current.routing.effectiveTab).toBe('bot-activity')
  })

  it('T-12b, T-15, T-16: opens requested plugin via setRightSidebarTab (plugin open), beats Home and memory, and memorizes per group', () => {
    const { result, rerender } = renderHook(() => useRightSidebarPipeline())
    expect(result.current.routing.effectiveTab).toBe('bot-activity')

    // T-12b: plugin open calls setRightSidebarTab(P1), bumping rightSidebarRouteRequestId.
    act(() => {
      useAppStore.getState().setRightSidebarTab(PLUGIN_ONE_TAB)
    })
    expect(result.current.routing.effectiveTab).toBe(PLUGIN_ONE_TAB)

    // Leave to group H (unvisited -> Home), then return to G -> P1 stayed memorized.
    act(() => {
      useAppStore.setState({ activeWorktreeId: GROUP_B_KEY })
    })
    rerender()
    expect(result.current.routing.effectiveTab).toBe('bot-activity')

    // T-15: H has no memory, route requests P2 -> P2 beats default Home.
    act(() => {
      useAppStore.getState().setRightSidebarTab(PLUGIN_TWO_TAB)
    })
    expect(result.current.routing.effectiveTab).toBe(PLUGIN_TWO_TAB)

    // Return to G -> still remembers P1 (independent from H).
    act(() => {
      useAppStore.setState({ activeWorktreeId: GROUP_A_KEY })
    })
    rerender()
    expect(result.current.routing.effectiveTab).toBe(PLUGIN_ONE_TAB)

    // T-16: G remembers P1, route requests P2 -> P2 beats memory.
    act(() => {
      useAppStore.getState().setRightSidebarTab(PLUGIN_TWO_TAB)
    })
    expect(result.current.routing.effectiveTab).toBe(PLUGIN_TWO_TAB)
  })

  it('T-17: ignores route requests for invisible tabs like Files in a group home', () => {
    const { result } = renderHook(() => useRightSidebarPipeline())
    expect(result.current.routing.effectiveTab).toBe('bot-activity')

    act(() => {
      useAppStore.getState().setRightSidebarTab('explorer')
    })
    expect(result.current.routing.effectiveTab).toBe('bot-activity')

    // Even after memorizing P1, requesting invisible Files never selects 'explorer'.
    act(() => {
      result.current.routing.selectActivityTab(PLUGIN_ONE_TAB, false)
    })
    expect(result.current.routing.effectiveTab).toBe(PLUGIN_ONE_TAB)

    act(() => {
      useAppStore.getState().setRightSidebarTab('explorer')
    })
    expect(result.current.routing.effectiveTab).not.toBe('explorer')
    expect(result.current.routing.effectiveTab).toBe('bot-activity')
  })

  it('T-18: computes group home plugin tabs and effective tab cleanly when sidebar starts closed and then opens', () => {
    useAppStore.setState({
      activeWorktreeId: GROUP_A_KEY,
      rightSidebarOpen: false,
      rightSidebarTab: PLUGIN_ONE_TAB
    })
    const { result, rerender } = renderHook(() => useRightSidebarPipeline())

    // While closed, activeWorktreeId is masked so isGroupHome is false.
    expect(result.current.activity.isBotPage).toBe(false)
    expect(result.current.activity.activeFolderWorkspaceKey).toBeNull()

    // Opening the sidebar without a new request lands on Home (T-11) with full group plugin tabs.
    act(() => {
      useAppStore.getState().setRightSidebarOpen(true)
    })
    rerender()

    expect(result.current.activity.isBotPage).toBe(true)
    expect(result.current.activity.visibleItems.map((item) => item.id)).toEqual([
      'bot-activity',
      PLUGIN_ONE_TAB,
      PLUGIN_TWO_TAB
    ])
    expect(result.current.routing.effectiveTab).toBe('bot-activity')

    // Closing and opening together with a plugin open request selects P2 (T-15).
    act(() => {
      useAppStore.getState().setRightSidebarOpen(false)
    })
    rerender()

    act(() => {
      useAppStore.getState().setRightSidebarTab(PLUGIN_TWO_TAB)
      useAppStore.getState().setRightSidebarOpen(true)
    })
    rerender()

    expect(result.current.activity.visibleItems.map((item) => item.id)).toEqual([
      'bot-activity',
      PLUGIN_ONE_TAB,
      PLUGIN_TWO_TAB
    ])
    expect(result.current.routing.effectiveTab).toBe(PLUGIN_TWO_TAB)
  })

  it('T-19: preserves single bot page effective tab across fresh, memorized, and requested states', () => {
    useAppStore.setState({
      activeWorktreeId: BOT_A_KEY,
      rightSidebarTab: PLUGIN_ONE_TAB
    })
    const { result, rerender } = renderHook(() => useRightSidebarPipeline())

    // Fresh single bot page defaults to Home.
    expect(result.current.routing.effectiveTab).toBe('bot-activity')

    // Memorized tab persists across leave and return.
    act(() => {
      result.current.routing.selectActivityTab(PLUGIN_ONE_TAB, false)
    })
    expect(result.current.routing.effectiveTab).toBe(PLUGIN_ONE_TAB)

    act(() => {
      useAppStore.setState({ activeWorktreeId: GROUP_A_KEY })
    })
    rerender()
    expect(result.current.routing.effectiveTab).toBe('bot-activity')

    act(() => {
      useAppStore.setState({ activeWorktreeId: BOT_A_KEY })
    })
    rerender()
    expect(result.current.routing.effectiveTab).toBe(PLUGIN_ONE_TAB)

    // Requested tab overrides memory on single bot page.
    act(() => {
      useAppStore.getState().setRightSidebarTab(PLUGIN_TWO_TAB)
    })
    expect(result.current.routing.effectiveTab).toBe(PLUGIN_TWO_TAB)
  })
})
