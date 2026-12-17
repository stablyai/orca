import React, { useCallback, useContext, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useTabStripOverflowNavigation } from './strip/tab-strip-overflow-navigation'
import { useTabStripDragScrollHandlers } from './strip/tab-strip-drag-scroll'
import type { TabBarProps } from './tab-bar-props'
import type { TabBarItem } from './model/tab-bar-item-model'
import { useTabBarRuntimeModel } from './model/use-tab-bar-runtime-model'
import { useTabBarCreateMenuShell } from './create-menu/use-tab-bar-create-menu-shell'
import { useTabBarItemProjection } from './model/use-tab-bar-item-projection'
import { renderTabBarSurface } from './strip/tab-bar-surface'
import { useTabBarItemActions } from './model/use-tab-bar-item-actions'
import { useActiveClientHostedBrowserRowId } from '@/runtime/browser/client-hosting/client-hosted-browser-row-state'
import { useEditorGroupFileDropOwner } from '../editor/file-drop/use-editor-group-file-drop-owner'
import {
  findBotByWorkspace,
  useBotGroupForWorkspace,
  useHostlessChatsAreLocal,
  useWorkspaceAgents
} from '../bots/bot-workspace'
import { homeBotLookupFor } from '../bots/bot-home-tab-order'
import {
  useSharedBotHostShells,
  useSharedBotOwnerAgents
} from '../bots/sharing/use-shared-bot-menu-reads'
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
import type { TabPinOptions } from '@/store/slices/tabs/tabs-slice-contract'
import { useTabFolderView } from './folders/use-tab-folder-view'
import { TabFolderRail } from './folders/TabFolderRail'
import { TabFolderOpenName, TabFolderRailHost } from './folders/tab-folder-rail-host'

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
  const { worktreeId, groupId, onPinFile } = props
  const runtime = useTabBarRuntimeModel({ worktreeId, groupId })
  const botGroup = useBotGroupForWorkspace(worktreeId)
  useSharedBotHosts()
  const createMenu = useTabBarCreateMenuShell()
  const projectedItems = useTabBarItemProjection({
    props,
    resolvedGroupId: runtime.resolvedGroupId,
    unifiedTabs: runtime.unifiedTabs,
    unifiedTabByVisibleId: runtime.unifiedTabByVisibleId,
    generatedTabTitlesEnabled: runtime.generatedTabTitlesEnabled,
    statusByRelativePath: runtime.statusByRelativePath
  })
  const bots = useWorkspaceAgents(worktreeId)
  // One catalog subscription: the page's agent (as useBotForWorkspace finds it) and each chat's Home lookup.
  const bot = findBotByWorkspace(bots, worktreeId)
  const sharedBot = bot !== null && sharedBotHostOf(bot.hostId) !== null
  const ownerAgents = useSharedBotOwnerAgents(bot, sharedBot, createMenu.newTabMenuOpen)
  const hostShells = useSharedBotHostShells(bot, sharedBot, createMenu.newTabMenuOpen, worktreeId)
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
  const railHost = useContext(TabFolderRailHost)
  const folderView = useTabFolderView({
    worktreeId,
    groupId: runtime.resolvedGroupId,
    orderedItems,
    sortableIds,
    // A strip mounted outside a pane header has no row for the rail, so it shows every tab.
    hasRail: railHost !== undefined
  })
  const shownItems = folderView.items
  const reorderedDropIndicators = useMemo(
    () =>
      shownItems === projectedItems.orderedItems
        ? null
        : buildTabDropIndicators(shownItems, projectedItems.hoveredInsertion),
    [shownItems, projectedItems.orderedItems, projectedItems.hoveredInsertion]
  )
  const itemProjection = {
    ...projectedItems,
    orderedItems: shownItems,
    sortableIds: folderView.sortableIds,
    dropIndicatorByVisibleId: reorderedDropIndicators ?? projectedItems.dropIndicatorByVisibleId
  }
  const pinnedSortableIds = useMemo(() => (pinnedHomeId ? [pinnedHomeId] : []), [pinnedHomeId])
  const stripSortableIds = useMemo(
    () => stripSortableIdsWithoutPinnedHome(folderView.sortableIds, pinnedHomeId),
    [folderView.sortableIds, pinnedHomeId]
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
        // Another chip's row is other tabs under the same projection.
        folderView.rail ? folderView.sortableIds.join(',') : '',
        ...clientHostedBrowserRows.map((row) => row.browserPageId)
      ].join('|'),
    [clientHostedBrowserRows, itemProjection.tabStripLayoutKey, folderView]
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
        clientHostedBrowserRows
      }),
      tabStripNavigation,
      tabStripDragScroll,
      activeClientHostedBrowserRowId,
      itemActions,
      surfaceRef,
      bot,
      sharedBot: sharedBot ? { ownerAgents, hostShells } : null,
      botGroup
    },
    t
  )
  const openFolderName = folderView.rail?.find((bucket) => bucket.active)?.folder?.name ?? null
  const activateItem = (item: TabBarItem | undefined): void => {
    if (item) {
      itemActions.activateItem(item)
    }
  }
  return (
    <>
      {folderView.rail && railHost
        ? createPortal(
            <TabFolderRail
              worktreeId={worktreeId}
              groupId={runtime.resolvedGroupId}
              buckets={folderView.rail}
              onOpenBucket={(key) => activateItem(folderView.tabToOpen(key))}
              onActivateTab={(tabId) =>
                activateItem(orderedItems.find((item) => item.unifiedTabId === tabId))
              }
            />,
            railHost
          )
        : null}
      <TabFolderOpenName value={openFolderName}>{surface}</TabFolderOpenName>
    </>
  )
}

export default React.memo(TabBarInner)
