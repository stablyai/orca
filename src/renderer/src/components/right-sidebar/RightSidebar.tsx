import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { LazyBotNowProbe } from '../bots/needs-you/LazyBotNowProbe'
import { botRefKey } from '@/lib/bot-hosts'
import { useSharedBotPendingBot } from '@/lib/shared-bot-pending-open'
import { RightSidebarPendingBotChats } from './RightSidebarPendingBotChats'
import { SidebarToggleIcon } from '@/components/icons/SidebarToggleIcon'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from '@/components/ui/tooltip'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { DndContext, useSensor, useSensors, closestCenter } from '@dnd-kit/core'
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { TabDragPointerSensor } from '../tab-group/drag/tab-drag-pointer-sensor'
import { getTopActivityBarLayout } from './activity-bar/activity-bar-overflow'
import { measureTabTitle } from './right-sidebar-tab-title-width'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { TopActivityOverflowMenu } from './activity-bar/activity-bar-buttons'
import { SortableActivityButton } from './activity-bar/sortable-activity-button'
import {
  activityOrderForPage,
  arrangeActivityItems,
  moveStripActivity,
  reorderActivityOrders
} from './activity-bar/activity-bar-arrangement'
import { getActiveChecksStatus } from './checks-panel/status/active-checks-status'
import { useShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import {
  RIGHT_SIDEBAR_MIN_WIDTH,
  selectRightSidebarActivityBarWidth
} from './layout/right-sidebar-width'
import { useTranslate } from '@/i18n/use-translate'
import { RightSidebarResizeHandle, useWidthReadout } from './layout/right-sidebar-resize-handle'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { RightSidebarPanelContent } from './right-sidebar-panel-content'
import { useCancelVaultSearchFocusOnPress } from './ai-vault/use-cancel-vault-search-focus-on-press'
import { RetainedPluginPanels } from './plugin-panels/RetainedPluginPanels'
import { shownPluginPanelTab } from './plugin-panels/plugin-panel-retention'
import { useMeasuredWidth } from './layout/right-sidebar-measured-width'
import { RightSidebarGutterResizeProvider } from './layout/right-sidebar-gutter-resize'
import { useRightSidebarSeamBand } from './layout/right-sidebar-seam-band'
import {
  isPairedWebClientWindow,
  shouldRenderDesktopWindowChrome
} from '@/app-shell/chrome/desktop-window-chrome'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { ActivityBarPositionMenuHost } from './activity-bar/lazy-activity-bar-position-menu'
import { useActivityBarContextPlugin } from './activity-bar/use-activity-bar-context-plugin'
import { RightSidebarTopActivityBar } from './activity-bar/right-sidebar-top-activity-bar'
import { RightSidebarPanelCard } from './layout/right-sidebar-panel-card'
import { cancelActivityBarFocusHandoff } from './activity-bar/activity-bar-focus-handoff'
import { activityBarDragAnnouncements } from './activity-bar/activity-bar-drag-announcements'
import {
  RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_PADDING,
  RIGHT_SIDEBAR_WINDOWS_TOP_ACTIVITY_STRIP_PADDING
} from './layout/right-sidebar-titlebar-drag-regions'
import { isPluginPanelTabKey } from '#shared/plugins/frames/plugin-tab-key'
import { CollapsedSidebarHeaderSpacer } from '@/app-shell/chrome/CollapsedSidebarHeaderSpacer'
import { useRightSidebarBotPageLayout } from '../bots/layout/use-bot-page-layout'
import { BotPageChatToggleButton } from './layout/BotPageChatToggleButton'
import { useRightSidebarBotActivityItems } from './activity-bar/use-right-sidebar-bot-activity-items'
import { useRightSidebarTabRouting } from './activity-bar/use-right-sidebar-tab-routing'
import { useRightSidebarPanelWidth } from './layout/use-right-sidebar-panel-width'
import { selectPendingCreationShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { appStoreActions } from '@/store/actions'

const RIGHT_SIDEBAR_POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 5 } }
// Stable props keep one member's catalog update from re-rendering every probe.
const MemberProbe = memo(LazyBotNowProbe)

// Tracked across unmounts so a route request fired while the lazy sidebar was closed still focuses vault search on first mount.
let seenVaultFocusRouteRequestId = 0

function RightSidebarInner(): React.JSX.Element {
  const t = useTranslate()
  const contextPlugin = useActivityBarContextPlugin()
  const [sideContextMenuOpen, setSideContextMenuOpen] = useState(false)
  useUiLanguageRevision()
  const hasDesktopWindowChrome = shouldRenderDesktopWindowChrome({
    platform: getRendererAppPlatform(),
    isWebClient: isPairedWebClientWindow()
  })
  const rightSidebarShortcut = useShortcutLabel('sidebar.right.toggle')
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen')
  const rightSidebarTab = useAppStoreKey('rightSidebarTab')
  const routeRequestId = useAppStoreKey('rightSidebarRouteRequestId')
  const routeFocusesVaultSearch = useAppStoreKey('rightSidebarRouteFocusesVaultSearch')
  const settingsFocusRequested = useAppStoreKey('aiVaultSearchFocusRequested')
  const lastRouteRequestId = useRef(seenVaultFocusRouteRequestId)
  const [focusVaultSearch, setFocusVaultSearch] = useState(false)
  const toggleRightSidebar = appStoreActions.toggleRightSidebar
  // Creation keeps the prior worktree active until handoff, so its panels would show that worktree.
  const creatingWorktree = useAppStore(selectPendingCreationShown)
  const pendingBot = useSharedBotPendingBot()
  const checksStatus = useAppStore((s) =>
    s.rightSidebarOpen && !creatingWorktree ? getActiveChecksStatus(s) : null
  )
  const activityBarPosition = useAppStoreKey('activityBarPosition')
  const setActivityBarPosition = appStoreActions.setActivityBarPosition
  const [topActivityStripWidth, setTopActivityStripWidth] = useState<number | null>(null)
  const items = useRightSidebarBotActivityItems({ rightSidebarOpen })
  const { visibleItems: availableItems, botBadgeSource, groupMembers, showsHomeTab } = items
  const { effectiveTab, selectActivityTab } = useRightSidebarTabRouting(items)

  const { order, botOrder, hidden } = useAppStoreFields(
    ['activityBarOrder', 'activityBarBotOrder', 'activityBarHidden'],
    useShallow((s) => ({
      order: s.activityBarOrder,
      botOrder: s.activityBarBotOrder,
      hidden: s.activityBarHidden
    }))
  )
  const setOrder = appStoreActions.setActivityBarOrder
  const setBotOrder = appStoreActions.setActivityBarBotOrder
  const orderedItems = useMemo(
    () =>
      arrangeActivityItems(availableItems, activityOrderForPage({ order, botOrder }, showsHomeTab)),
    [availableItems, order, botOrder, showsHomeTab]
  )
  const visibleItems = useMemo(
    () => orderedItems.filter((item) => !hidden.includes(item.id) || !item.pluginKey),
    [orderedItems, hidden]
  )
  const tabTitle = orderedItems.find((item) => item.id === effectiveTab)?.title
  const visibleItemIds = useMemo(() => visibleItems.map((item) => item.id), [visibleItems])
  const hiddenActiveItem = orderedItems.find(
    (item) => item.id === effectiveTab && hidden.includes(item.id) && item.pluginKey
  )
  // PointerSensor takes macOS full screen's one stray move after a press for a drag and eats the click (#49455).
  const sensors = useSensors(useSensor(TabDragPointerSensor, RIGHT_SIDEBAR_POINTER_SENSOR_OPTIONS))
  useEffect(() => cancelActivityBarFocusHandoff, [])

  useEffect(() => {
    if (lastRouteRequestId.current === routeRequestId) {
      if (!rightSidebarOpen || creatingWorktree || effectiveTab !== 'vault') {
        setFocusVaultSearch(false)
      }
      return
    }
    lastRouteRequestId.current = routeRequestId
    seenVaultFocusRouteRequestId = routeRequestId
    setFocusVaultSearch(
      routeFocusesVaultSearch &&
        rightSidebarOpen &&
        !creatingWorktree &&
        rightSidebarTab === 'vault' &&
        effectiveTab === 'vault' &&
        !settingsFocusRequested
    )
  }, [
    routeRequestId,
    rightSidebarOpen,
    rightSidebarTab,
    effectiveTab,
    creatingWorktree,
    settingsFocusRequested,
    routeFocusesVaultSearch
  ])

  useCancelVaultSearchFocusOnPress(focusVaultSearch, setFocusVaultSearch)

  const activityBarSideWidth = selectRightSidebarActivityBarWidth({ activityBarPosition })
  // A shown plugin panel takes the panel space from RetainedPluginPanels, which sits outside the
  // open/closed switch so a kept panel survives closing the sidebar. A pending shared-agent open
  // takes the panel space instead, so the plugin panel is hidden (and kept if it opted in).
  const showsPanels = rightSidebarOpen && !creatingWorktree && !pendingBot
  const activeTabIsPlugin = isPluginPanelTabKey(effectiveTab)
  const botLayout = useRightSidebarBotPageLayout({
    showsHomeTab,
    activeFolderWorkspaceKey: items.activeFolderWorkspaceKey,
    rightSidebarOpen,
    hasVisiblePanel: showsPanels,
    activeTabIsPlugin,
    activityBarSideWidth
  })
  const { maxWidth, renderedWidth: renderedRightSidebarWidth } = useRightSidebarPanelWidth({
    isBotPage: showsHomeTab,
    botSavedWidth: botLayout.savedPanelWidth
  })
  const resizeHandleRef = useRef<HTMLDivElement | null>(null)
  const announceDraftWidth = useWidthReadout(resizeHandleRef)
  const { containerRef, isResizing, onResizeStart } = useSidebarResize<HTMLDivElement>({
    isOpen: rightSidebarOpen,
    width: renderedRightSidebarWidth,
    minWidth: RIGHT_SIDEBAR_MIN_WIDTH,
    maxWidth,
    deltaSign: -1,
    renderedExtraWidth: activityBarSideWidth,
    applyRenderedSize: botLayout.applyRenderedSize,
    setWidth: botLayout.setPanelWidth,
    onDraftWidthChange: announceDraftWidth
  })
  const topActivityStripRef = useMeasuredWidth(setTopActivityStripWidth)
  // The grab continues 4 px past the handle into the panel; the workspace's scrollbars sit right at the seam.
  const seamBand = useRightSidebarSeamBand({
    enabled: botLayout.showResizeHandle,
    containerRef,
    handleRef: resizeHandleRef,
    startResize: onResizeStart
  })
  const gutterHoverOwnerRef = useRef<HTMLElement | null>(null)
  const onResizeStartRef = useRef(onResizeStart)
  useLayoutEffect(() => {
    onResizeStartRef.current = onResizeStart
  })
  // Stable, so the panels below never re-render for the resize callback's width-dependent identity.
  const gutterResize = useMemo(
    () => ({
      startResize: (event: React.MouseEvent) => onResizeStartRef.current(event),
      containerRef,
      handleRef: resizeHandleRef,
      hoverOwnerRef: gutterHoverOwnerRef
    }),
    [containerRef]
  )

  const shownPluginPanel = shownPluginPanelTab(showsPanels, effectiveTab)
  const panelContent = rightSidebarOpen ? (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden scrollbar-sleek-parent">
      {pendingBot ? (
        <RightSidebarPendingBotChats bot={pendingBot} />
      ) : creatingWorktree ? (
        <div className="flex flex-1 items-center justify-center px-4 text-center text-[11px] text-muted-foreground">
          {t(
            'auto.components.right.sidebar.index.creatingWorkspace',
            'Available when the workspace is ready'
          )}
        </div>
      ) : (
        // Keep panels mounted across worktree switches; remounts caused Windows IPC storms and multi-second freezes.
        <RightSidebarGutterResizeProvider value={gutterResize}>
          <RightSidebarPanelContent
            effectiveTab={effectiveTab}
            tabTitle={tabTitle}
            rightSidebarOpen={rightSidebarOpen}
            focusVaultSearch={focusVaultSearch}
            onVaultSearchFocusHandled={() => setFocusVaultSearch(false)}
          />
        </RightSidebarGutterResizeProvider>
      )}
    </div>
  ) : null

  const topActivityLayout = useMemo(
    () =>
      getTopActivityBarLayout(
        visibleItems,
        topActivityStripWidth,
        effectiveTab,
        hasDesktopWindowChrome
          ? RIGHT_SIDEBAR_WINDOWS_TOP_ACTIVITY_STRIP_PADDING
          : RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_PADDING,
        measureTabTitle,
        Boolean(hiddenActiveItem)
      ),
    [visibleItems, topActivityStripWidth, effectiveTab, hasDesktopWindowChrome, hiddenActiveItem]
  )

  const sideActivityBarIcons = visibleItems.map((item) => (
    <SortableActivityButton
      key={item.id}
      item={item}
      layout="side"
      active={effectiveTab === item.id}
      onClick={(fromKeyboard) => selectActivityTab(item.id, fromKeyboard)}
      statusIndicator={item.id === 'checks' ? checksStatus : null}
    />
  ))

  const closeButton = rightSidebarOpen ? (
    <>
      <BotPageChatToggleButton
        visibility={botLayout.visibility}
        activeTabIsPlugin={activeTabIsPlugin}
        onToggle={botLayout.toggleChatPane}
      />
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="sidebar-toggle mr-1"
            onClick={toggleRightSidebar}
            {...keepPaneFocusPressProps}
            aria-label={t('auto.components.right.sidebar.index.e8e2e4ce74', 'Toggle right sidebar')}
          >
            <SidebarToggleIcon side="right" size={16} />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {t(
            'auto.components.right.sidebar.index.9fffaf17c1',
            'Toggle right sidebar ({{value0}})',
            {
              value0: rightSidebarShortcut
            }
          )}
        </TooltipContent>
      </Tooltip>
    </>
  ) : null

  const topActivityBarProps = {
    hasDesktopWindowChrome,
    topActivityStripRef,
    topActivityLayout,
    effectiveTab,
    onSelectTab: selectActivityTab,
    checksStatus,
    closeButton,
    activityBarPosition,
    onChangeActivityBarPosition: setActivityBarPosition,
    arrangementItems: orderedItems,
    hiddenActiveItem,
    isBotPage: showsHomeTab,
    leadingHeaderSpacer: botLayout.needsCollapsedLeftHeaderSpacer
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[
        (args) => ({ ...args.transform, ...(activityBarPosition === 'top' ? { y: 0 } : { x: 0 }) })
      ]}
      accessibility={{ announcements: activityBarDragAnnouncements(orderedItems, t) }}
      onDragEnd={({ active, over }) => {
        if (!over || active.id === over.id) {
          return
        }
        // The strip's sortable tabs reorder among their strip slots; tabs under More follow in order.
        const strip = activityBarPosition === 'top' ? topActivityLayout.visibleItems : visibleItems
        const next = moveStripActivity(
          visibleItems.map((item) => item.id),
          new Set(strip.map((item) => item.id)),
          String(active.id),
          String(over.id)
        )
        if (next) {
          const orders = reorderActivityOrders({ order, botOrder }, showsHomeTab, next)
          if (showsHomeTab) {
            setBotOrder(orders.botOrder)
          } else {
            setOrder(orders.order)
          }
        }
      }}
    >
      <div
        ref={containerRef}
        // main.css [data-shell-card] lets the open panel reach the window's right edge.
        data-right-sidebar-open={rightSidebarOpen ? '' : undefined}
        data-right-sidebar-maximized={botLayout.visibility.isSidePaneMaximized ? '' : undefined}
        data-right-sidebar-flush-left={botLayout.flushLeftEdge ? '' : undefined}
        className={botLayout.containerClassName}
      >
        <div
          data-right-sidebar-panel-column=""
          className="flex flex-col flex-1 min-w-0 bg-app-canvas overflow-hidden"
          {...seamBand}
        >
          {activityBarPosition === 'top' ? (
            <RightSidebarTopActivityBar {...topActivityBarProps} />
          ) : (
            <div className="flex h-(--app-header-height) min-h-(--app-header-height) items-center border-b border-sidebar-border pl-3 right-sidebar-header-side-inset right-sidebar-header-drag">
              {botLayout.needsCollapsedLeftHeaderSpacer ? <CollapsedSidebarHeaderSpacer /> : null}
              <span className="min-w-0 truncate text-[11px] font-semibold uppercase tracking-wider text-foreground">
                {tabTitle}
              </span>
              <TooltipProvider>
                <div className="flex items-center gap-0.5 pr-1 right-sidebar-header-no-drag">
                  {closeButton}
                </div>
              </TooltipProvider>
            </div>
          )}

          <RightSidebarPanelCard activityBarPosition={activityBarPosition}>
            {activityBarPosition === 'top' && hasDesktopWindowChrome ? (
              <RightSidebarTopActivityBar {...topActivityBarProps} placement="card" />
            ) : null}
            {shownPluginPanel ? null : panelContent}
            <RetainedPluginPanels shownTabKey={shownPluginPanel} />
          </RightSidebarPanelCard>
        </div>

        {botLayout.showResizeHandle ? (
          <RightSidebarResizeHandle
            handleRef={resizeHandleRef}
            isResizing={isResizing}
            width={renderedRightSidebarWidth}
            maxWidth={maxWidth}
            onResizeStart={onResizeStart}
            onWidthChange={botLayout.setPanelWidth}
          />
        ) : null}

        {activityBarPosition === 'side' && (
          <ContextMenu onOpenChange={setSideContextMenuOpen}>
            <ContextMenuTrigger
              asChild
              onContextMenu={contextPlugin.onContextMenu}
              onPointerDown={contextPlugin.onPointerDown}
            >
              <div className="flex flex-col items-center w-10 min-w-[40px] bg-app-canvas side-activity-bar-windows-inset">
                <TooltipProvider>
                  <SortableContext items={visibleItemIds} strategy={verticalListSortingStrategy}>
                    {sideActivityBarIcons}
                  </SortableContext>
                  {hiddenActiveItem && (
                    <TopActivityOverflowMenu
                      items={[hiddenActiveItem]}
                      activeTab={effectiveTab}
                      onSelect={selectActivityTab}
                      checksStatus={checksStatus}
                      arrangementItems={orderedItems}
                      activityBarPosition={activityBarPosition}
                      onChangeActivityBarPosition={setActivityBarPosition}
                      isBotPage={showsHomeTab}
                    />
                  )}
                </TooltipProvider>
              </div>
            </ContextMenuTrigger>
            <ActivityBarPositionMenuHost
              open={sideContextMenuOpen}
              currentPosition={activityBarPosition}
              onChangePosition={setActivityBarPosition}
              pluginKey={contextPlugin.pluginKey}
              itemId={contextPlugin.itemId}
              items={orderedItems}
              isBotPage={showsHomeTab}
            />
          </ContextMenu>
        )}
        {botBadgeSource}
        {/* Home already publishes each member's count while mounted. */}
        {(!showsPanels || shownPluginPanel) &&
          groupMembers.map((bot) => <MemberProbe key={botRefKey(bot)} bot={bot} />)}
      </div>
    </DndContext>
  )
}

export default React.memo(RightSidebarInner)
