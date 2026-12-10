import { describe, expect, it } from 'vitest'
import {
  activityOrderForPage,
  arrangeActivityItems,
  mergeActivityOrder,
  moveStripActivity,
  reorderActivityOrders
} from './activity-bar-arrangement'
import { getDefaultRightSidebarActivityItems } from './right-sidebar-default-activity-items'
import { getVisibleRightSidebarActivityItems } from './right-sidebar-activity-visibility'
import { resolveRightSidebarEffectiveTab } from './right-sidebar-effective-tab'
import { getPluginPanelActivityItems } from '../plugin-panels/plugin-panel-activity-items'
import type { ActivityBarItem } from './activity-bar-buttons'
import { translate } from '@/i18n/i18n'

describe('activity bar arrangement', () => {
  const items = [{ id: 'explorer' }, { id: 'checks' }, { id: 'plugin-a', pluginKey: 'plugin-a' }]
  it('uses default order and appends new panels after saved items', () => {
    expect(arrangeActivityItems(items, []).map((item) => item.id)).toEqual([
      'explorer',
      'checks',
      'plugin-a'
    ])
    expect(
      arrangeActivityItems(
        [...items, { id: 'plugin-b', pluginKey: 'plugin-b' }],
        ['checks', 'explorer', 'plugin-a']
      ).map((item) => item.id)
    ).toEqual(['checks', 'explorer', 'plugin-a', 'plugin-b'])
  })
  it('ignores removed and duplicate ids', () => {
    expect(
      arrangeActivityItems(items, ['removed', 'checks', 'checks']).map((item) => item.id)
    ).toEqual(['explorer', 'checks', 'plugin-a'])
  })
  it('retains unavailable slots across a reorder and restores them', () => {
    const saved = ['explorer', 'checks', 'plugin-a']
    const updated = mergeActivityOrder(saved, ['plugin-a', 'explorer'])
    expect(updated).toEqual(['plugin-a', 'checks', 'explorer'])
    expect(arrangeActivityItems(items, updated).map((item) => item.id)).toEqual([
      'plugin-a',
      'checks',
      'explorer'
    ])
  })
  it('inserts newly available built-ins before plugins', () => {
    const workspaceB = [
      { id: 'explorer' },
      { id: 'vault' },
      { id: 'checks' },
      { id: 'plugin-a', pluginKey: 'plugin-a' }
    ]
    expect(
      arrangeActivityItems(workspaceB, ['checks', 'explorer', 'plugin-a']).map((item) => item.id)
    ).toEqual(['checks', 'explorer', 'vault', 'plugin-a'])
  })
  it('keeps a plugin moved ahead of saved built-ins in place', () => {
    const items = [
      { id: 'explorer' },
      { id: 'vault' },
      { id: 'workspaces' },
      { id: 'plugin-a', pluginKey: 'plugin-a' }
    ]
    expect(
      arrangeActivityItems(items, ['plugin-a', 'explorer', 'vault']).map((item) => item.id)
    ).toEqual(['plugin-a', 'explorer', 'vault', 'workspaces'])
  })
  it('inserts a missing built-in immediately after its saved predecessor', () => {
    const defaults = [
      { id: 'explorer' },
      { id: 'workspaces' },
      { id: 'vault' },
      { id: 'plugin-a', pluginKey: 'plugin-a' }
    ]
    expect(
      arrangeActivityItems(defaults, ['explorer', 'plugin-a', 'vault']).map((item) => item.id)
    ).toEqual(['explorer', 'workspaces', 'plugin-a', 'vault'])
  })
  it.each([
    [
      ['explorer', 'plugin:test/panel', 'vault'],
      ['explorer', 'plugin:test/panel', 'vault', 'workspaces', 'pr-checks', 'source-control']
    ],
    [
      ['plugin:test/panel', 'explorer', 'vault'],
      ['plugin:test/panel', 'explorer', 'vault', 'workspaces', 'pr-checks', 'source-control']
    ]
  ])('inserts folder tabs using the production default for saved %j', (saved, expected) => {
    const defaults = getDefaultRightSidebarActivityItems({
      t: translate,
      explorerShortcut: '',
      sourceControlShortcut: '',
      checksShortcut: '',
      portsShortcut: ''
    })
    const plugin = {
      id: 'plugin:test/panel' as const,
      pluginKey: 'test',
      icon: defaults[0].icon,
      title: 'Plugin',
      shortcut: ''
    }
    const folderItems = getVisibleRightSidebarActivityItems([...defaults, plugin], {
      isFolder: true,
      isFolderWorkspace: true,
      hasRemoteHost: false,
      isBot: false,
      isGroupHome: false,
      hasChatWorkers: false
    })
    expect(arrangeActivityItems(folderItems, saved).map((item) => item.id)).toEqual(expected)
  })
  it('places newly available PR Checks after its saved built-in predecessor', () => {
    const defaults = getDefaultRightSidebarActivityItems({
      t: translate,
      explorerShortcut: '',
      sourceControlShortcut: '',
      checksShortcut: '',
      portsShortcut: ''
    })
    const plugin = {
      id: 'plugin:test/panel' as const,
      pluginKey: 'test',
      icon: defaults[0].icon,
      title: 'Plugin',
      shortcut: ''
    }
    const available = [
      ...defaults.filter((item) =>
        ['explorer', 'vault', 'pr-checks', 'source-control', 'checks'].includes(item.id)
      ),
      plugin
    ]
    expect(
      arrangeActivityItems(available, [
        'explorer',
        'plugin:test/panel',
        'vault',
        'source-control',
        'checks'
      ]).map((item) => item.id)
    ).toEqual(['explorer', 'plugin:test/panel', 'vault', 'pr-checks', 'source-control', 'checks'])
  })
  it('keeps bot-page tabs in their page order and lets a saved order move them', () => {
    const defaults = getDefaultRightSidebarActivityItems({
      t: translate,
      explorerShortcut: '',
      sourceControlShortcut: '',
      checksShortcut: '',
      portsShortcut: '',
      isBot: true,
      needsYou: 0,
      connectorsNeedingOwner: 0
    })
    const botItems = getVisibleRightSidebarActivityItems(defaults, {
      isFolder: true,
      isFolderWorkspace: true,
      hasRemoteHost: false,
      isBot: true,
      isGroupHome: false,
      hasChatWorkers: false
    })
    expect(arrangeActivityItems(botItems, []).map((item) => item.id)).toEqual([
      'bot-activity',
      'bot-connectors',
      'bot-chats',
      'explorer'
    ])
    expect(
      arrangeActivityItems(botItems, ['bot-chats', 'bot-activity', 'explorer']).map(
        (item) => item.id
      )
    ).toEqual(['bot-chats', 'bot-activity', 'bot-connectors', 'explorer'])
  })
  it('keeps workspace and bot-page orders apart in both move sequences', () => {
    const workspaceIds = ['explorer', 'checks', 'source-control', 'plugin:test/panel']
    const start: { order: string[]; botOrder: string[] } = { order: workspaceIds, botOrder: [] }
    const dragChatsFirst = reorderActivityOrders(start, true, [
      'bot-chats',
      'bot-activity',
      'bot-connectors',
      'explorer'
    ])
    expect(dragChatsFirst.order).toEqual(workspaceIds)
    expect(dragChatsFirst.botOrder).toEqual([
      'bot-chats',
      'bot-activity',
      'bot-connectors',
      'explorer'
    ])
    const moveCheckedFirst = reorderActivityOrders(dragChatsFirst, false, [
      'checks',
      'explorer',
      'source-control',
      'plugin:test/panel'
    ])
    expect(moveCheckedFirst.botOrder).toEqual([
      'bot-chats',
      'bot-activity',
      'bot-connectors',
      'explorer'
    ])
    expect(activityOrderForPage(moveCheckedFirst, false)).toEqual([
      'checks',
      'explorer',
      'source-control',
      'plugin:test/panel'
    ])
  })
  it('moves a strip tab among the strip and lists More after it, with nothing saved', () => {
    const shown = ['explorer', 'checks', 'source-control', 'ports', 'vault', 'plugin:test/panel']
    const strip = new Set(['explorer', 'checks'])
    // Move Checks left with the strip showing only Explorer and Checks.
    const moved = moveStripActivity(shown, strip, 'checks', 'explorer')
    expect(moved).toEqual([
      'checks',
      'explorer',
      'source-control',
      'ports',
      'vault',
      'plugin:test/panel'
    ])
    expect(reorderActivityOrders({ order: [], botOrder: [] }, false, moved ?? []).order).toEqual(
      moved
    )
    expect(moveStripActivity(shown, strip, 'explorer', 'explorer')).toBeNull()
    expect(moveStripActivity(shown, strip, 'vault', 'explorer')).toBeNull()
  })

  it('keeps a pinned active tab in the strip when another strip tab moves past it', () => {
    // Strip shows Explorer, Checks and the pinned Worktrees (active); Source Control, Ports, Agents sit under More.
    const shown = ['explorer', 'checks', 'source-control', 'ports', 'vault', 'workspaces']
    const strip = new Set(['explorer', 'checks', 'workspaces'])
    // Move Checks right, past the pinned tab.
    expect(moveStripActivity(shown, strip, 'checks', 'workspaces')).toEqual([
      'explorer',
      'workspaces',
      'checks',
      'source-control',
      'ports',
      'vault'
    ])
    // Drag Explorer onto the pinned tab.
    expect(moveStripActivity(shown, strip, 'explorer', 'workspaces')).toEqual([
      'checks',
      'workspaces',
      'explorer',
      'source-control',
      'ports',
      'vault'
    ])
  })
})

describe('group home, bot page, and workspace visibility and arrangement', () => {
  const PLUGIN_ONE_TAB = 'plugin:local.plugin-a/panel-1' as const
  const PLUGIN_TWO_TAB = 'plugin:local.plugin-b/panel-2' as const

  const pluginOneAndTwo = [
    {
      id: 'panel-1',
      title: 'Panel One',
      tabKey: PLUGIN_ONE_TAB,
      pluginKey: 'local.plugin-a',
      pluginName: 'Plugin A'
    },
    {
      id: 'panel-2',
      title: 'Panel Two',
      tabKey: PLUGIN_TWO_TAB,
      pluginKey: 'local.plugin-b',
      pluginName: 'Plugin B'
    }
  ]

  function buildActivityItems({
    isBot = false,
    showsHomeTab = isBot,
    showsPeopleTab = false,
    plugins = pluginOneAndTwo
  }: {
    isBot?: boolean
    showsHomeTab?: boolean
    showsPeopleTab?: boolean
    plugins?: typeof pluginOneAndTwo
  }): ActivityBarItem[] {
    const builtIns = getDefaultRightSidebarActivityItems({
      t: translate,
      explorerShortcut: '',
      sourceControlShortcut: '',
      checksShortcut: '',
      portsShortcut: '',
      isBot,
      showsHomeTab,
      needsYou: 0,
      connectorsNeedingOwner: 0,
      showsPeopleTab
    })
    const pluginItems = getPluginPanelActivityItems(plugins).map((item) => ({
      ...item,
      labeledTab: showsHomeTab
    }))
    return [...builtIns, ...pluginItems]
  }

  it('T-01: keeps group home with no plugins identical to the botOnly baseline', () => {
    const items = buildActivityItems({ isBot: false, showsHomeTab: true, plugins: [] })
    const visible = getVisibleRightSidebarActivityItems(items, {
      isFolder: true,
      isFolderWorkspace: true,
      hasRemoteHost: false,
      isBot: false,
      isGroupHome: true,
      hasChatWorkers: false
    })
    expect(visible.map((item) => item.id)).toEqual(['bot-activity'])
    expect(
      visible.map((item) => ({ id: item.id, title: item.title, labeledTab: item.labeledTab }))
    ).toEqual([{ id: 'bot-activity', title: 'Home', labeledTab: true }])
  })

  it('T-02: appends enabled plugin tabs after botOnly tabs on group home without folder panels', () => {
    const items = buildActivityItems({ isBot: false, showsHomeTab: true })
    const visible = getVisibleRightSidebarActivityItems(items, {
      isFolder: true,
      isFolderWorkspace: true,
      hasRemoteHost: false,
      isBot: false,
      isGroupHome: true,
      hasChatWorkers: false
    })
    expect(visible.map((item) => item.id)).toEqual(['bot-activity', PLUGIN_ONE_TAB, PLUGIN_TWO_TAB])

    // An item marked both botOnly and pluginKey must not be duplicated.
    const dualItem: ActivityBarItem = {
      ...items[1],
      pluginKey: 'plugin-dual'
    }
    const pluginTwoItem = items.at(-1)
    expect(pluginTwoItem).toBeDefined()
    const visibleWithDual = getVisibleRightSidebarActivityItems(
      [items[0], dualItem, ...(pluginTwoItem ? [pluginTwoItem] : [])],
      {
        isFolder: true,
        isFolderWorkspace: true,
        hasRemoteHost: false,
        isBot: false,
        isGroupHome: true,
        hasChatWorkers: false
      }
    )
    expect(visibleWithDual.map((item) => item.id)).toEqual(['bot-activity', PLUGIN_TWO_TAB])
  })

  it('T-03: omits disabled plugins from group home while preserving enabled ones in order', () => {
    const items = buildActivityItems({
      isBot: false,
      showsHomeTab: true,
      plugins: [pluginOneAndTwo[0]]
    })
    const visible = getVisibleRightSidebarActivityItems(items, {
      isFolder: true,
      isFolderWorkspace: true,
      hasRemoteHost: false,
      isBot: false,
      isGroupHome: true,
      hasChatWorkers: false
    })
    expect(visible.map((item) => item.id)).toEqual(['bot-activity', PLUGIN_ONE_TAB])
  })

  it('T-04: filters out every non-botOnly non-plugin built-in tab on group home', () => {
    const base = buildActivityItems({ isBot: false, showsHomeTab: true, showsPeopleTab: true })
    const extraNonPlugin: ActivityBarItem = {
      id: 'explorer',
      title: 'Search',
      icon: base[0].icon,
      shortcut: '',
      onBotPage: true
    }
    const visible = getVisibleRightSidebarActivityItems([...base, extraNonPlugin], {
      isFolder: true,
      isFolderWorkspace: true,
      hasRemoteHost: true,
      isBot: false,
      isGroupHome: true,
      hasChatWorkers: true
    })
    expect(visible.map((item) => item.id)).toEqual(['bot-activity', PLUGIN_ONE_TAB, PLUGIN_TWO_TAB])
  })

  it('T-07: applies bot-page drag order placing P2 before P1 to group home display order', () => {
    const items = buildActivityItems({ isBot: false, showsHomeTab: true })
    const groupVisible = getVisibleRightSidebarActivityItems(items, {
      isFolder: true,
      isFolderWorkspace: true,
      hasRemoteHost: false,
      isBot: false,
      isGroupHome: true,
      hasChatWorkers: false
    })
    const orders = {
      order: ['explorer', PLUGIN_ONE_TAB, PLUGIN_TWO_TAB],
      botOrder: [
        'bot-activity',
        'bot-connectors',
        'bot-chats',
        'explorer',
        PLUGIN_TWO_TAB,
        PLUGIN_ONE_TAB
      ]
    }
    const arranged = arrangeActivityItems(groupVisible, activityOrderForPage(orders, true))
    expect(arranged.map((item) => item.id)).toEqual([
      'bot-activity',
      PLUGIN_TWO_TAB,
      PLUGIN_ONE_TAB
    ])
  })

  it('T-07b: lets bot-page drag order place P1 before Home while freshly opened group still defaults to Home', () => {
    const items = buildActivityItems({ isBot: false, showsHomeTab: true })
    const groupVisible = getVisibleRightSidebarActivityItems(items, {
      isFolder: true,
      isFolderWorkspace: true,
      hasRemoteHost: false,
      isBot: false,
      isGroupHome: true,
      hasChatWorkers: false
    })
    const orders = {
      order: [],
      botOrder: [PLUGIN_ONE_TAB, 'bot-activity', PLUGIN_TWO_TAB]
    }
    const arranged = arrangeActivityItems(groupVisible, activityOrderForPage(orders, true))
    expect(arranged.map((item) => item.id)).toEqual([
      PLUGIN_ONE_TAB,
      'bot-activity',
      PLUGIN_TWO_TAB
    ])
    // Routing receives unsorted visibleItems (Home first), so a freshly opened group still defaults to Home.
    const effectiveTab = resolveRightSidebarEffectiveTab({
      normalizedActiveTab: PLUGIN_ONE_TAB,
      visibleItems: groupVisible,
      activeFolderWorkspaceKey: 'folder:group-a',
      rememberedFolderTab: null,
      leadWithFirstTab: true
    })
    expect(effectiveTab).toBe('bot-activity')
  })

  it('T-08: preserves single bot page tab list, order, and labeledTab snapshot', () => {
    const items = buildActivityItems({ isBot: true, showsHomeTab: true })
    const visible = getVisibleRightSidebarActivityItems(items, {
      isFolder: true,
      isFolderWorkspace: true,
      hasRemoteHost: false,
      isBot: true,
      isGroupHome: false,
      hasChatWorkers: false
    })
    expect(
      visible.map((item) => ({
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
  })

  it('T-09: preserves regular git and folder workspace tab lists and keeps plugin labeledTab false', () => {
    const items = buildActivityItems({ isBot: false, showsHomeTab: false })
    const gitVisible = getVisibleRightSidebarActivityItems(items, {
      isFolder: false,
      isFolderWorkspace: false,
      hasRemoteHost: false,
      isBot: false,
      isGroupHome: false,
      hasChatWorkers: false
    })
    expect(
      gitVisible.map((item) => ({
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

    const folderVisible = getVisibleRightSidebarActivityItems(items, {
      isFolder: true,
      isFolderWorkspace: true,
      hasRemoteHost: false,
      isBot: false,
      isGroupHome: false,
      hasChatWorkers: false
    })
    expect(
      folderVisible.map((item) => ({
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

  it('T-10: keeps regular workspace drag order independent of bot-page and group-home drag order', () => {
    const initial = {
      order: ['explorer', 'vault', 'source-control', 'checks', PLUGIN_ONE_TAB, PLUGIN_TWO_TAB],
      botOrder: ['bot-activity', PLUGIN_ONE_TAB, PLUGIN_TWO_TAB]
    }
    const afterGroupReorder = reorderActivityOrders(initial, true, [
      PLUGIN_TWO_TAB,
      'bot-activity',
      PLUGIN_ONE_TAB
    ])
    expect(afterGroupReorder.order).toEqual(initial.order)
    expect(afterGroupReorder.botOrder).toEqual([PLUGIN_TWO_TAB, 'bot-activity', PLUGIN_ONE_TAB])

    const workspaceItems = getVisibleRightSidebarActivityItems(
      buildActivityItems({ isBot: false, showsHomeTab: false }),
      {
        isFolder: false,
        isFolderWorkspace: false,
        hasRemoteHost: false,
        isBot: false,
        isGroupHome: false,
        hasChatWorkers: false
      }
    )
    expect(
      arrangeActivityItems(workspaceItems, activityOrderForPage(afterGroupReorder, false)).map(
        (item) => item.id
      )
    ).toEqual(['explorer', 'vault', 'source-control', 'checks', PLUGIN_ONE_TAB, PLUGIN_TWO_TAB])
  })
})
