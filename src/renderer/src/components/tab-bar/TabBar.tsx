import { useChatTabOwner } from '@/runtime/native-chat/naming/structured-conversation-name'
import React, { useCallback, useMemo } from 'react'
import { useTabStripOverflowNavigation } from './strip/tab-strip-overflow-navigation'
import { useTabStripDragScrollHandlers } from './strip/tab-strip-drag-scroll'
import type { TabBarProps } from './tab-bar-props'
import type { TabBarItem } from './model/tab-bar-item-model'
import { useTabBarRuntimeModel } from './model/use-tab-bar-runtime-model'
import { useTabBarCreateMenuShell } from './create-menu/use-tab-bar-create-menu-shell'
import { useTabBarItemProjection } from './model/use-tab-bar-item-projection'
import { TabStripTooltipProvider } from './strip/TabStripTooltipProvider'
import { renderTabBarSurface } from './strip/tab-bar-surface'
import { useTabBarItemActions } from './model/use-tab-bar-item-actions'
import { useActiveClientHostedBrowserRowId } from '@/runtime/browser/client-hosting/client-hosted-browser-row-state'
import { useEditorGroupFileDropOwner } from '../editor/file-drop/use-editor-group-file-drop-owner'
import {
  findBotByWorkspace,
  useBotGroupForWorkspace,
  useHostlessChatsAreLocal,
  useWorkspaceAgents
} from '@/lib/bots/workspaces/bot-workspace'
import { homeBotLookupFor } from '@/lib/workspace/tabs/order/bot-home-tab-order'
import {
  useSharedBotHostShells,
  useSharedBotOwnerAgents
} from '../bots/sharing/use-shared-bot-menu-reads'
import { useIsSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTabStripScrollMemory } from './strip/tab-strip-scroll-memory'
import type { ClientHostedBrowserRow } from '#shared/browser/client-hosting/client-hosted-browser-rows'
import { buildTabDropIndicators } from './model/tab-bar-item-model'
import { findPinnedHomeTabId, stripSortableIdsWithoutPinnedHome } from './model/pinned-home-tab'
import { withPinnedHomeFirst } from '@/lib/workspace/tabs/order/pinned-home-order'
import { resolveRenderedTabStrip } from './strip/rendered-tab-strip'
import { TAB_STRIP_WINDOW_MIN_TABS } from './strip/tab-strip-window'
import { TAB_PILL_MIN_WIDTH_PX, TAB_PINNED_ICON_ONLY_WIDTH_PX } from './strip/tab-width-rules'
import type { TabPinOptions } from '@/store/slices/tabs/tabs-slice-contract'

const EMPTY_ROWS: readonly ClientHostedBrowserRow[] = []
const itemIdOf = (item: TabBarItem): string => item.id
const idOf = (id: string): string => id

function computeCompactStripSlotWidths(
  orderedItems: readonly TabBarItem[],
  pinnedHomeCount: number,
  pinnedBrowserTabsIconOnly: boolean
): readonly number[] | undefined {
  const stripCount = orderedItems.length - pinnedHomeCount
  if (!pinnedBrowserTabsIconOnly || stripCount < TAB_STRIP_WINDOW_MIN_TABS) {
    return undefined
  }
  let hasCompact = false
  const widths: number[] = []
  for (let i = 0; i < stripCount; i++) {
    const item = orderedItems[i + pinnedHomeCount]
    if (item.type === 'browser' && item.isPinned) {
      widths.push(TAB_PINNED_ICON_ONLY_WIDTH_PX)
      hasCompact = true
    } else {
      widths.push(TAB_PILL_MIN_WIDTH_PX)
    }
  }
  return hasCompact ? widths : undefined
}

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
  const { worktreeId, groupId, onPinFile } = props
  const runtime = useTabBarRuntimeModel({ worktreeId, groupId })
  const botGroup = useBotGroupForWorkspace(worktreeId)
  const createMenu = useTabBarCreateMenuShell()
  const projectedItems = useTabBarItemProjection({
    props,
    resolvedGroupId: runtime.resolvedGroupId,
    unifiedTabs: runtime.unifiedTabs,
    unifiedTabByVisibleId: runtime.unifiedTabByVisibleId,
    generatedTabTitlesEnabled: runtime.generatedTabTitlesEnabled,
    statusByRelativePath: runtime.statusByRelativePath
  })
  const legacyOwner = useChatTabOwner(
    props.agentSessionTabs?.find(
      (tab) => tab.executionHostId == null && tab.worktreeId === worktreeId
    )
  )
  const bots = useWorkspaceAgents(worktreeId)
  // One catalog subscription: the page's agent (as useBotForWorkspace finds it) and each chat's Home lookup.
  const bot = findBotByWorkspace(bots, worktreeId)
  const sharedBot = useIsSharedBotHost(bot?.hostId)
  const ownerAgents = useSharedBotOwnerAgents(bot, sharedBot, createMenu.newTabMenuOpen)
  const hostShells = useSharedBotHostShells(bot, sharedBot, createMenu.newTabMenuOpen, worktreeId)
  // Pinned Home detection and tab rows share the same host-specific lookup.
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
  const togglePinned = (item: TabBarItem, opts?: TabPinOptions): void => {
    // pinTab/unpinTab mirror the change to the host for remote-server tabs.
    if (item.isPinned) {
      runtime.unpinTab(item.unifiedTabId, opts)
      return
    }
    if (item.type === 'editor' && onPinFile && !opts?.layoutOwnerHandled) {
      onPinFile(item.data.id, item.unifiedTabId)
      return
    }
    runtime.pinTab(item.unifiedTabId, opts)
  }
  const itemActions = useTabBarItemActions({
    props,
    orderedItems,
    pinnedHomeId,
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
  const pinnedBrowserTabsIconOnly = useAppStoreKey(
    'settings',
    (settings) => settings?.pinnedBrowserTabsIconOnly === true
  )
  const stripSlotWidths = useMemo(
    () =>
      computeCompactStripSlotWidths(
        orderedItems,
        pinnedSortableIds.length,
        pinnedBrowserTabsIconOnly
      ),
    [orderedItems, pinnedBrowserTabsIconOnly, pinnedSortableIds.length]
  )
  // Why memoized: the key spans every tab, and a windowed strip re-renders as it scrolls.
  const stripLayoutKey = useMemo(
    () =>
      [
        pinnedBrowserTabsIconOnly ? '1' : '0',
        itemProjection.tabStripLayoutKey,
        ...clientHostedBrowserRows.map((row) => row.browserPageId)
      ].join('|'),
    [clientHostedBrowserRows, itemProjection.tabStripLayoutKey, pinnedBrowserTabsIconOnly]
  )
  const tabStripNavigation = useTabStripOverflowNavigation({
    activeVisibleTabId: itemProjection.activeVisibleTabId,
    activeDockSlotId: activeClientHostedBrowserRowId ?? itemProjection.activeVisibleTabId,
    isFocused: props.isFocused,
    layoutKey: stripLayoutKey,
    slotIds,
    slotWidths: stripSlotWidths,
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

  const surface = renderTabBarSurface(
    {
      props,
      runtime,
      createMenu,
      itemProjection,
      strip: resolveRenderedTabStrip({
        itemProjection,
        pinnedSortableIds,
        stripSortableIds,
        slotWidths: stripSlotWidths,
        clientHostedBrowserRows
      }),
      tabStripNavigation,
      tabStripDragScroll,
      activeClientHostedBrowserRowId,
      itemActions,
      homeBotFor,
      legacyOwner,
      surfaceRef,
      bot,
      sharedBot: sharedBot ? { ownerAgents, hostShells } : null,
      botGroup
    },
    t
  )
  return <TabStripTooltipProvider>{surface}</TabStripTooltipProvider>
}

export default React.memo(TabBarInner)
