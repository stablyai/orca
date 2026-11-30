import React, { useCallback, useMemo } from 'react'
import { useTabStripOverflowNavigation } from './strip/tab-strip-overflow-navigation'
import { useTabStripDragScrollHandlers } from './strip/tab-strip-drag-scroll'
import type { TabBarProps } from './tab-bar-props'
import type { TabBarItem } from './model/tab-bar-item-model'
import { useTabBarRuntimeModel } from './model/use-tab-bar-runtime-model'
import { useTabBarCreateMenuController } from './create-menu/use-tab-bar-create-menu-controller'
import { usePluginNewFileMenuOptions } from './create-menu/use-plugin-new-file-menu-options'
import { useTabBarItemProjection } from './model/use-tab-bar-item-projection'
import { renderTabBarSurface } from './strip/tab-bar-surface'
import { useTabBarItemActions } from './model/use-tab-bar-item-actions'
import { useActiveClientHostedBrowserRowId } from '@/runtime/browser/client-hosting/client-hosted-browser-row-state'
import { useEditorGroupFileDropOwner } from '../editor/file-drop/use-editor-group-file-drop-owner'
import {
  findBotByWorkspace,
  useBotGroupForWorkspace,
  useHostlessChatsAreLocal
} from '../bots/bot-workspace'
import { homeBotLookupFor } from '../bots/bot-home-tab-order'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { useSharedBotOwnerAgents } from '../bots/sharing/use-shared-bot-owner-agents'
import {
  sharedBotHostOf,
  useSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { useTabStripScrollMemory } from './strip/tab-strip-scroll-memory'
import type { ClientHostedBrowserRow } from '../../../../shared/browser/client-hosting/client-hosted-browser-rows'
import { buildTabDropIndicators } from './model/tab-bar-item-model'
import {
  findPinnedHomeTabId,
  stripSortableIdsWithoutPinnedHome,
  withPinnedHomeFirst
} from './model/pinned-home-tab'
import { resolveRenderedTabStrip } from './strip/rendered-tab-strip'

const EMPTY_ROWS: readonly ClientHostedBrowserRow[] = []
const itemIdOf = (item: TabBarItem): string => item.id
const idOf = (id: string): string => id

type TabBarSurfaceRef = (node: HTMLDivElement | null) => void

// Why: a hook result stays referentially stable under React Compiler; an inline ref is rebuilt
// every render, detaching the file-drop owner and cancelling the pending menu focus handoff.
function useTabBarSurfaceRef(
  clearPendingNewTabMenuFocusOnUnmount: TabBarSurfaceRef,
  attachFileDropOwner: (node: HTMLElement | null) => void
): TabBarSurfaceRef {
  return useCallback(
    (node: HTMLDivElement | null) => {
      clearPendingNewTabMenuFocusOnUnmount(node)
      attachFileDropOwner(node)
    },
    [attachFileDropOwner, clearPendingNewTabMenuFocusOnUnmount]
  )
}

function TabBarInner(props: TabBarProps): React.JSX.Element {
  const t = useTranslate()
  const {
    worktreeId,
    groupId,
    terminalOnly = false,
    onNewTerminalTab,
    onNewTerminalWithShell,
    onNewBrowserTab,
    onNewSimulatorTab,
    onNewFileTab,
    onOpenFileTab,
    onPinFile
  } = props
  const runtime = useTabBarRuntimeModel({ worktreeId, groupId })
  const botGroup = useBotGroupForWorkspace(worktreeId)
  useSharedBotHosts()
  const baseCreateMenu = useTabBarCreateMenuController({
    worktreeId,
    resolvedGroupId: runtime.resolvedGroupId,
    showAgentLaunchItems: props.showAgentLaunchItems,
    terminalOnly,
    mobileEmulatorEnabled: runtime.mobileEmulatorEnabled,
    managedBrowserCreationEnabled: runtime.managedBrowserCreationEnabled,
    mobileEmulatorCreationEnabled: runtime.mobileEmulatorCreationEnabled,
    workspaceHasSimulatorTab: runtime.workspaceHasSimulatorTab,
    showWindowsShellMenu: runtime.showWindowsShellMenu,
    projectRuntimeShellMenuMode: runtime.projectRuntimeShellMenuMode,
    defaultWindowsShell: runtime.defaultWindowsShell,
    defaultWindowsPowerShellImplementation: runtime.defaultWindowsPowerShellImplementation,
    agentDetectionTarget: runtime.agentDetectionTarget,
    windowsTerminalCapabilities: runtime.windowsTerminalCapabilities,
    onNewTerminalTab,
    onNewTerminalWithShell,
    onNewBrowserTab,
    onNewSimulatorTab,
    onNewFileTab,
    onOpenFileTab
  })
  const pluginCreateMenu = usePluginNewFileMenuOptions(
    baseCreateMenu.createMenuOptions,
    baseCreateMenu.handleSelectCreateMenuOption,
    runtime.resolvedGroupId
  )
  const createMenu = {
    ...baseCreateMenu,
    createMenuOptions: pluginCreateMenu.menuOptions,
    handleSelectCreateMenuOption: pluginCreateMenu.onSelectMenuOption
  }
  const projectedItems = useTabBarItemProjection({
    props,
    resolvedGroupId: runtime.resolvedGroupId,
    unifiedTabs: runtime.unifiedTabs,
    unifiedTabByVisibleId: runtime.unifiedTabByVisibleId,
    generatedTabTitlesEnabled: runtime.generatedTabTitlesEnabled,
    statusByRelativePath: runtime.statusByRelativePath
  })
  const botsEnabled = useBotsEnabled()
  const bots = useBots(botsEnabled && parseWorkspaceKey(worktreeId)?.type === 'folder')
  // One catalog subscription: the page's bot (as useBotForWorkspace finds it) and each chat's Home lookup.
  const bot = findBotByWorkspace(bots, worktreeId)
  const sharedBot = bot !== null && sharedBotHostOf(bot.hostId) !== null
  const ownerAgents = useSharedBotOwnerAgents(bot, sharedBot, baseCreateMenu.newTabMenuOpen)
  // Each chat asks for the bot on its own host, as its row does, so a mixed-host group never borrows another's Home.
  // Null on a strip no bot calls home (any Git worktree, bots off), which then skips the walk over its tabs.
  // A tab saved without a host joins the lookup only once this app's records own the workspace.
  const hostlessLocal = useHostlessChatsAreLocal(bots, worktreeId)
  const homeBotFor = useMemo(
    () => homeBotLookupFor(bots, worktreeId, () => hostlessLocal),
    [bots, worktreeId, hostlessLocal]
  )
  const pinnedHomeId = useMemo(
    () => findPinnedHomeTabId(projectedItems.orderedItems, homeBotFor),
    [projectedItems.orderedItems, homeBotFor]
  )
  // Why memoized: dnd-kit re-renders every tab in a context whose items array changes identity.
  const orderedItems = useMemo(
    () => withPinnedHomeFirst(projectedItems.orderedItems, pinnedHomeId, itemIdOf),
    [projectedItems.orderedItems, pinnedHomeId]
  )
  const sortableIds = useMemo(
    () => withPinnedHomeFirst(projectedItems.sortableIds, pinnedHomeId, idOf),
    [projectedItems.sortableIds, pinnedHomeId]
  )
  const reorderedDropIndicators = useMemo(
    () =>
      orderedItems === projectedItems.orderedItems
        ? null
        : buildTabDropIndicators(orderedItems, projectedItems.hoveredInsertion),
    [orderedItems, projectedItems.orderedItems, projectedItems.hoveredInsertion]
  )
  const itemProjection = {
    ...projectedItems,
    orderedItems,
    sortableIds,
    dropIndicatorByVisibleId: reorderedDropIndicators ?? projectedItems.dropIndicatorByVisibleId
  }
  const pinnedSortableIds = useMemo(() => (pinnedHomeId ? [pinnedHomeId] : []), [pinnedHomeId])
  const stripSortableIds = useMemo(
    () => stripSortableIdsWithoutPinnedHome(sortableIds, pinnedHomeId),
    [sortableIds, pinnedHomeId]
  )
  const togglePinned = (item: TabBarItem): void => {
    // pinTab/unpinTab mirror the change to the host for remote-server tabs.
    if (item.isPinned) {
      runtime.unpinTab(item.unifiedTabId)
      return
    }
    if (item.type === 'editor' && onPinFile) {
      onPinFile(item.data.id, item.unifiedTabId)
      return
    }
    runtime.pinTab(item.unifiedTabId)
  }
  const itemActions = useTabBarItemActions({
    props,
    togglePinned,
    toggleTabViewMode: runtime.toggleTabViewMode
  })
  // Read here, not just where the rows render: the real tabs have to know when a row took over.
  const activeClientHostedBrowserRowId = useActiveClientHostedBrowserRowId({
    worktreeId,
    groupId: runtime.resolvedGroupId,
    groupActiveTabId: props.groupActiveTabId ?? null
  })
  const clientHostedBrowserRows = props.clientHostedBrowserRows ?? EMPTY_ROWS
  const slotIds = useMemo(
    () => [...stripSortableIds, ...clientHostedBrowserRows.map((row) => row.browserPageId)],
    [clientHostedBrowserRows, stripSortableIds]
  )
  // Why memoized: the key spans every tab, and a windowed strip re-renders as it scrolls.
  const stripLayoutKey = useMemo(
    () =>
      [
        itemProjection.tabStripLayoutKey,
        ...clientHostedBrowserRows.map((row) => row.browserPageId)
      ].join('|'),
    [clientHostedBrowserRows, itemProjection.tabStripLayoutKey]
  )
  const tabStripNavigation = useTabStripOverflowNavigation({
    activeVisibleTabId: itemProjection.activeVisibleTabId,
    activeDockSlotId: activeClientHostedBrowserRowId ?? itemProjection.activeVisibleTabId,
    isFocused: props.isFocused,
    layoutKey: stripLayoutKey,
    slotIds,
    worktreeId
  })
  useTabStripScrollMemory(
    groupId,
    worktreeId,
    tabStripNavigation.tabStripRef,
    itemProjection.activeVisibleTabId
  )
  const attachFileDropOwner = useEditorGroupFileDropOwner({ worktreeId, groupId })
  const { clearPendingNewTabMenuFocusOnUnmount } = createMenu
  const surfaceRef = useTabBarSurfaceRef(clearPendingNewTabMenuFocusOnUnmount, attachFileDropOwner)
  const tabStripDragScroll = useTabStripDragScrollHandlers(tabStripNavigation.scrollTabStrip, {
    start: tabStripNavigation.tabStripOverflowState.canScrollStart,
    end: tabStripNavigation.tabStripOverflowState.canScrollEnd
  })

  return renderTabBarSurface(
    {
      props,
      runtime,
      createMenu,
      itemProjection,
      strip: resolveRenderedTabStrip({
        itemProjection,
        pinnedSortableIds,
        stripSortableIds,
        clientHostedBrowserRows
      }),
      tabStripNavigation,
      tabStripDragScroll,
      activeClientHostedBrowserRowId,
      itemActions,
      surfaceRef,
      bot,
      sharedBot: sharedBot ? { ownerAgents } : null,
      botGroup
    },
    t
  )
}

export default React.memo(TabBarInner)
