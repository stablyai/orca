import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSharedBotPendingBot } from '@/lib/shared-bot-pending-open'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { cn } from '@/lib/class-names'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import { TooltipProvider } from '@/components/ui/tooltip'
import { DndContext, useSensor, useSensors, closestCenter } from '@dnd-kit/core'
import { TabDragPointerSensor } from '../tab-group/drag/tab-drag-pointer-sensor'
import { getTopActivityBarLayout } from './activity-bar/activity-bar-overflow'
import { measureTabTitle } from './right-sidebar-tab-title-width'
import {
  activityOrderForPage,
  arrangeActivityItems,
  moveStripActivity,
  reorderActivityOrders
} from './activity-bar/activity-bar-arrangement'
import { getActiveChecksStatus } from './checks-panel/status/active-checks-status'
import {
  RIGHT_SIDEBAR_MIN_WIDTH,
  selectRightSidebarActivityBarWidth
} from './layout/right-sidebar-width'
import { useTranslate } from '@/i18n/use-translate'
import { RightSidebarResizeHandle, useWidthReadout } from './layout/right-sidebar-resize-handle'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { shownPluginPanelTab } from './plugin-panels/plugin-panel-retention'
import { useMeasuredWidth } from './layout/right-sidebar-measured-width'
import { useRightSidebarSeamBand } from './layout/right-sidebar-seam-band'
import {
  isPairedWebClientWindow,
  shouldRenderDesktopWindowChrome
} from '@/app-shell/chrome/desktop-window-chrome'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { RightSidebarTopActivityBar } from './activity-bar/right-sidebar-top-activity-bar'
import {
  RightSidebarDragOverlay,
  RightSidebarSideActivityBar
} from './activity-bar/right-sidebar-side-activity-bar'
import { RightSidebarPanelCard } from './layout/right-sidebar-panel-card'
import { RightSidebarSplitBody } from './layout/right-sidebar-split-body'
import {
  RightSidebarCloseButton,
  RightSidebarSplitToggleButton,
  splitAwareCollisionDetection,
  useRightSidebarSplitDrag,
  useRightSidebarVaultFocus
} from './layout/right-sidebar-split-controls'
import { resolveRightSidebarSecondaryEffectiveTab } from './layout/right-sidebar-split-state'
import { cancelActivityBarFocusHandoff } from './activity-bar/activity-bar-focus-handoff'
import { activityBarDragAnnouncements } from './activity-bar/activity-bar-drag-announcements'
import {
  RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_PADDING,
  RIGHT_SIDEBAR_WINDOWS_TOP_ACTIVITY_STRIP_PADDING
} from './layout/right-sidebar-titlebar-drag-regions'
import { useRightSidebarBotActivityItems } from './activity-bar/use-right-sidebar-bot-activity-items'
import { useRightSidebarTabRouting } from './activity-bar/use-right-sidebar-tab-routing'
import { useRightSidebarPanelWidth } from './layout/use-right-sidebar-panel-width'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { appStoreActions } from '@/store/actions'

const RIGHT_SIDEBAR_POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 5 } }

function RightSidebarInner(): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const hasDesktopWindowChrome = shouldRenderDesktopWindowChrome({
    platform: getRendererAppPlatform(),
    isWebClient: isPairedWebClientWindow()
  })
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen')
  const rightSidebarSecondaryTab = useAppStoreKey('rightSidebarSecondaryTab')
  const rightSidebarSplitRatio = useAppStoreKey('rightSidebarSplitRatio')
  const setRightSidebarWidth = appStoreActions.setRightSidebarWidth
  const toggleRightSidebar = appStoreActions.toggleRightSidebar
  const setRightSidebarSecondaryTab = appStoreActions.setRightSidebarSecondaryTab
  const setRightSidebarSplitTabs = appStoreActions.setRightSidebarSplitTabs
  const setRightSidebarSplitRatio = appStoreActions.setRightSidebarSplitRatio
  const setRightSidebarSecondaryEffectiveTab = appStoreActions.setRightSidebarSecondaryEffectiveTab
  const swapRightSidebarSplitTabs = appStoreActions.swapRightSidebarSplitTabs
  // Creation keeps the prior worktree active until handoff, so its panels would show that worktree.
  const creatingWorktree = useAppStore(selectWorktreeCreationSurfaceShown)
  const pendingBot = useSharedBotPendingBot()
  const checksStatus = useAppStore((s) =>
    s.rightSidebarOpen && !creatingWorktree ? getActiveChecksStatus(s) : null
  )
  const activityBarPosition = useAppStoreKey('activityBarPosition')
  const setActivityBarPosition = appStoreActions.setActivityBarPosition
  const [topActivityStripWidth, setTopActivityStripWidth] = useState<number | null>(null)
  const {
    visibleItems: availableItems,
    activeFolderWorkspaceKey,
    pluginSystemEnabled,
    pluginFetchStatus,
    installedPluginTabKeys,
    isBotPage,
    botBadgeSource
  } = useRightSidebarBotActivityItems({ rightSidebarOpen })
  const { effectiveTab, selectActivityTab } = useRightSidebarTabRouting({
    visibleItems: availableItems,
    activeFolderWorkspaceKey,
    pluginSystemEnabled,
    pluginFetchStatus,
    installedPluginTabKeys,
    isBotPage
  })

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
      arrangeActivityItems(availableItems, activityOrderForPage({ order, botOrder }, isBotPage)),
    [availableItems, order, botOrder, isBotPage]
  )
  const visibleItems = useMemo(
    () => orderedItems.filter((item) => !hidden.includes(item.id) || !item.pluginKey),
    [orderedItems, hidden]
  )
  const secondaryEffectiveTab = useMemo(
    () =>
      resolveRightSidebarSecondaryEffectiveTab({
        secondaryTab: rightSidebarSecondaryTab,
        primaryEffectiveTab: effectiveTab,
        visibleItems
      }),
    [rightSidebarSecondaryTab, effectiveTab, visibleItems]
  )
  const tabTitle = orderedItems.find((item) => item.id === effectiveTab)?.title
  const secondaryTabTitle = secondaryEffectiveTab
    ? orderedItems.find((item) => item.id === secondaryEffectiveTab)?.title
    : undefined
  const visibleItemIds = useMemo(() => visibleItems.map((item) => item.id), [visibleItems])
  const hiddenActiveItem = orderedItems.find(
    (item) => item.id === effectiveTab && hidden.includes(item.id) && item.pluginKey
  )
  // PointerSensor takes macOS full screen's one stray move after a press for a drag and eats the click (#49455).
  const sensors = useSensors(useSensor(TabDragPointerSensor, RIGHT_SIDEBAR_POINTER_SENSOR_OPTIONS))
  useEffect(() => cancelActivityBarFocusHandoff, [])
  const showsPanels = rightSidebarOpen && !creatingWorktree && !pendingBot
  useEffect(() => {
    setRightSidebarSecondaryEffectiveTab(showsPanels ? secondaryEffectiveTab : null)
  }, [showsPanels, secondaryEffectiveTab, setRightSidebarSecondaryEffectiveTab])
  useEffect(
    () => () => setRightSidebarSecondaryEffectiveTab(null),
    [setRightSidebarSecondaryEffectiveTab]
  )

  const { focusVaultSearch, clearVaultSearchFocus } = useRightSidebarVaultFocus({
    rightSidebarOpen,
    creatingWorktree,
    effectiveTab,
    secondaryEffectiveTab
  })

  const activityBarSideWidth = selectRightSidebarActivityBarWidth({ activityBarPosition })
  const { maxWidth, renderedWidth: renderedRightSidebarWidth } = useRightSidebarPanelWidth()
  const resizeHandleRef = useRef<HTMLDivElement | null>(null)
  const announceDraftWidth = useWidthReadout(resizeHandleRef)
  const { containerRef, isResizing, onResizeStart } = useSidebarResize<HTMLDivElement>({
    isOpen: rightSidebarOpen,
    width: renderedRightSidebarWidth,
    minWidth: RIGHT_SIDEBAR_MIN_WIDTH,
    maxWidth,
    deltaSign: -1,
    renderedExtraWidth: activityBarSideWidth,
    setWidth: setRightSidebarWidth,
    onDraftWidthChange: announceDraftWidth
  })
  const topActivityStripRef = useMeasuredWidth(setTopActivityStripWidth)
  // The grab continues 4 px past the handle into the panel; the workspace's scrollbars sit right at the seam.
  const seamBand = useRightSidebarSeamBand({
    enabled: rightSidebarOpen,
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

  // A shown plugin panel takes the panel space from RetainedPluginPanels, which sits outside the
  // open/closed switch so a kept panel survives closing the sidebar. A pending shared-agent open
  // takes the panel space instead, so the plugin panel is hidden (and kept if it opted in).
  const isSplit = showsPanels && secondaryEffectiveTab !== null
  const shownPluginPanel = shownPluginPanelTab(showsPanels, effectiveTab)
  const shownSecondaryPluginPanel = secondaryEffectiveTab
    ? shownPluginPanelTab(showsPanels, secondaryEffectiveTab)
    : null

  const canSplit = showsPanels && visibleItems.length >= 2
  const splitButton = (
    <RightSidebarSplitToggleButton
      canSplit={canSplit}
      isSplit={isSplit}
      effectiveTab={effectiveTab}
      secondaryEffectiveTab={secondaryEffectiveTab}
      visibleItems={visibleItems}
      setRightSidebarSecondaryTab={setRightSidebarSecondaryTab}
      setRightSidebarSplitTabs={setRightSidebarSplitTabs}
    />
  )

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

  const closeButton = (
    <RightSidebarCloseButton rightSidebarOpen={rightSidebarOpen} onToggle={toggleRightSidebar} />
  )

  const topActivityBarProps = {
    hasDesktopWindowChrome,
    topActivityStripRef,
    topActivityLayout,
    effectiveTab,
    onSelectTab: selectActivityTab,
    checksStatus,
    splitButton,
    closeButton,
    activityBarPosition,
    onChangeActivityBarPosition: setActivityBarPosition,
    arrangementItems: orderedItems,
    hiddenActiveItem,
    isBotPage
  }

  const handleStripReorder = useCallback(
    (activeId: string, overId: string) => {
      const strip = activityBarPosition === 'top' ? topActivityLayout.visibleItems : visibleItems
      const next = moveStripActivity(
        visibleItems.map((item) => item.id),
        new Set(strip.map((item) => item.id)),
        activeId,
        overId
      )
      if (next) {
        const orders = reorderActivityOrders({ order, botOrder }, isBotPage, next)
        if (isBotPage) {
          setBotOrder(orders.botOrder)
        } else {
          setOrder(orders.order)
        }
      }
    },
    [
      activityBarPosition,
      botOrder,
      isBotPage,
      order,
      setBotOrder,
      setOrder,
      topActivityLayout.visibleItems,
      visibleItems
    ]
  )

  const { activeDragTab, onDragStart, onDragCancel, onDragEnd } = useRightSidebarSplitDrag({
    canSplit,
    visibleItems,
    effectiveTab,
    secondaryEffectiveTab,
    setRightSidebarSplitTabs,
    onStripReorder: handleStripReorder
  })
  const activeDragItem = activeDragTab
    ? orderedItems.find((item) => item.id === activeDragTab)
    : undefined

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={canSplit ? splitAwareCollisionDetection : closestCenter}
      modifiers={
        canSplit
          ? undefined
          : [
              (args) => ({
                ...args.transform,
                ...(activityBarPosition === 'top' ? { y: 0 } : { x: 0 })
              })
            ]
      }
      accessibility={{ announcements: activityBarDragAnnouncements(orderedItems, t) }}
      onDragStart={onDragStart}
      onDragCancel={onDragCancel}
      onDragEnd={onDragEnd}
    >
      <div
        ref={containerRef}
        // main.css [data-shell-card] lets the open panel reach the window's right edge.
        data-right-sidebar-open={rightSidebarOpen ? '' : undefined}
        className={cn(
          'relative flex-shrink-0 flex flex-row',
          // Allow the open resize handle to overflow; at width zero, clip mounted content and icons.
          rightSidebarOpen ? 'overflow-visible' : 'overflow-hidden'
        )}
      >
        <div
          data-right-sidebar-panel-column=""
          className="flex flex-col flex-1 min-w-0 bg-app-canvas overflow-hidden"
          {...seamBand}
        >
          {activityBarPosition === 'top' ? (
            <RightSidebarTopActivityBar {...topActivityBarProps} />
          ) : (
            /* The 40px activity bar absorbs part of the 138px window-control overlay; inset the header by the remaining 98px. */
            <div className="flex h-(--app-header-height) min-h-(--app-header-height) items-center justify-between border-b border-sidebar-border px-3 right-sidebar-header-side-inset right-sidebar-header-drag">
              <span className="min-w-0 truncate text-[11px] font-semibold uppercase tracking-wider text-foreground">
                {tabTitle}
              </span>
              <TooltipProvider>
                <div className="flex items-center">
                  {splitButton}
                  {closeButton}
                </div>
              </TooltipProvider>
            </div>
          )}

          <RightSidebarPanelCard activityBarPosition={activityBarPosition}>
            {activityBarPosition === 'top' && hasDesktopWindowChrome ? (
              <RightSidebarTopActivityBar {...topActivityBarProps} placement="card" />
            ) : null}
            <RightSidebarSplitBody
              isSplit={isSplit}
              canSplit={canSplit}
              rightSidebarOpen={rightSidebarOpen}
              splitRatio={rightSidebarSplitRatio}
              onSplitRatioChange={setRightSidebarSplitRatio}
              effectiveTab={effectiveTab}
              tabTitle={tabTitle}
              secondaryEffectiveTab={secondaryEffectiveTab}
              secondaryTabTitle={secondaryTabTitle}
              shownPluginPanel={shownPluginPanel}
              shownSecondaryPluginPanel={shownSecondaryPluginPanel}
              creatingWorktree={creatingWorktree}
              pendingBot={pendingBot}
              gutterResize={gutterResize}
              focusVaultSearch={focusVaultSearch}
              onVaultSearchFocusHandled={clearVaultSearchFocus}
              visibleItems={visibleItems}
              checksStatus={checksStatus}
              onSelectSecondaryTab={setRightSidebarSecondaryTab}
              onSwap={swapRightSidebarSplitTabs}
              onCloseSplit={() => setRightSidebarSecondaryTab(null)}
              activeDragTab={activeDragTab}
            />
          </RightSidebarPanelCard>
        </div>

        {rightSidebarOpen ? (
          <RightSidebarResizeHandle
            handleRef={resizeHandleRef}
            isResizing={isResizing}
            width={renderedRightSidebarWidth}
            maxWidth={maxWidth}
            onResizeStart={onResizeStart}
            onWidthChange={setRightSidebarWidth}
          />
        ) : null}

        {activityBarPosition === 'side' && (
          <RightSidebarSideActivityBar
            visibleItems={visibleItems}
            visibleItemIds={visibleItemIds}
            orderedItems={orderedItems}
            effectiveTab={effectiveTab}
            onSelectTab={selectActivityTab}
            checksStatus={checksStatus}
            hiddenActiveItem={hiddenActiveItem}
            activityBarPosition={activityBarPosition}
            onChangeActivityBarPosition={setActivityBarPosition}
            isBotPage={isBotPage}
          />
        )}
        {botBadgeSource}
      </div>
      <RightSidebarDragOverlay activeDragItem={activeDragItem} />
    </DndContext>
  )
}

export default React.memo(RightSidebarInner)
