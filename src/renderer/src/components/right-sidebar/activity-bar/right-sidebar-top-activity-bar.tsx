import React, { useCallback, useMemo, useState } from 'react'
import type { ActiveRightSidebarTab, ActivityBarPosition } from '#shared/ui-chrome/ui-chrome-types'
import type { CheckStatus as CoarseCheckStatus } from '#shared/github/pull-requests/pull-request-types'
import type { MotionTargetId } from '#shared/motion/motion-presets'
type CheckStatus = CoarseCheckStatus | 'cancelled'
import { cn } from '@/lib/class-names'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { TopActivityOverflowMenu, type ActivityBarItem } from './activity-bar-buttons'
import type { TopActivityBarLayout } from './activity-bar-overflow'
import { SortableActivityButton } from './sortable-activity-button'
import { MotionSwitchIndicator } from '@/components/motion/motion-switch-indicator'
import { useMotionPresetForTarget } from '@/components/motion/use-motion-preset'
import { SortableContext, horizontalListSortingStrategy } from '@dnd-kit/sortable'

import { ActivityBarPositionMenuHost } from './lazy-activity-bar-position-menu'
import { useActivityBarContextPlugin } from './use-activity-bar-context-plugin'
import {
  RIGHT_SIDEBAR_HEADER_NO_DRAG_CLASS_NAME,
  RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_CLASS_NAME,
  RIGHT_SIDEBAR_WINDOWS_TOP_ACTIVITY_STRIP_CLASS_NAME
} from '@/components/right-sidebar/layout/right-sidebar-titlebar-drag-regions'

export function RightSidebarTopActivityBar({
  hasDesktopWindowChrome,
  topActivityStripRef,
  topActivityLayout,
  effectiveTab,
  onSelectTab,
  checksStatus,
  closeButton,
  activityBarPosition,
  onChangeActivityBarPosition,
  arrangementItems,
  hiddenActiveItem,
  isBotPage = false,
  placement = 'titlebar'
}: {
  /** With desktop window chrome the tabs leave the titlebar for the top of the panel card. */
  placement?: 'titlebar' | 'card'
  arrangementItems: ActivityBarItem[]
  hiddenActiveItem?: ActivityBarItem
  isBotPage?: boolean
  hasDesktopWindowChrome: boolean
  topActivityStripRef: (node: HTMLDivElement | null) => void
  topActivityLayout: TopActivityBarLayout<ActivityBarItem>
  effectiveTab: ActiveRightSidebarTab
  onSelectTab: (tab: ActiveRightSidebarTab, fromKeyboard: boolean) => void
  checksStatus: CheckStatus | null
  closeButton: React.ReactNode
  activityBarPosition: ActivityBarPosition
  onChangeActivityBarPosition: (pos: ActivityBarPosition) => void
}): React.JSX.Element {
  const contextPlugin = useActivityBarContextPlugin()
  const [contextMenuOpen, setContextMenuOpen] = useState(false)
  const [draggingItemId, setDraggingItemId] = useState<string | null>(null)
  const onDragStateChange = useCallback((itemId: string, dragging: boolean) => {
    setDraggingItemId((current) => {
      if (dragging) {
        return itemId
      }
      return current === itemId ? null : current
    })
  }, [])
  const motionTargetId: MotionTargetId = isBotPage
    ? 'chat.rightSidebarSegments'
    : 'rightSidebar.activityBar'
  const motionPreset = useMotionPresetForTarget(motionTargetId)
  const motionSwitchPreset = motionPreset?.preset ?? null
  const dragHidesIndicator = draggingItemId !== null && draggingItemId === effectiveTab
  const showMotionIndicator = motionSwitchPreset !== null && !dragHidesIndicator
  const motionEffects = useMemo(
    () => (motionPreset ? { press: motionPreset.press, hover: motionPreset.hover } : undefined),
    [motionPreset]
  )
  const pillGap = topActivityLayout.visibleItems.some((item) => item.labeledTab) && 'gap-0.5'
  const visibleItemIds = useMemo(
    () => topActivityLayout.visibleItems.map((item) => item.id),
    [topActivityLayout.visibleItems]
  )
  const indicatorLayoutKey = topActivityLayout.visibleItems
    .map(
      (item) =>
        `${item.id}:${item.labeledTab ? item.title : ''}:${item.count ?? ''}:${topActivityLayout.compactIds.has(item.id) ? 'c' : 'f'}`
    )
    .join('|')
  const tabs = (
    <SortableContext items={visibleItemIds} strategy={horizontalListSortingStrategy}>
      {topActivityLayout.visibleItems.map((item) => (
        <SortableActivityButton
          key={item.id}
          item={item}
          active={effectiveTab === item.id}
          onClick={(fromKeyboard) => onSelectTab(item.id, fromKeyboard)}
          layout="top"
          statusIndicator={item.id === 'checks' ? checksStatus : null}
          compact={topActivityLayout.compactIds.has(item.id)}
          showIndicator={showMotionIndicator}
          motionEffects={motionEffects}
          onDragStateChange={onDragStateChange}
        />
      ))}
    </SortableContext>
  )
  const motionIndicator =
    motionSwitchPreset && !dragHidesIndicator ? (
      <MotionSwitchIndicator
        targetId={motionTargetId}
        activeKey={effectiveTab}
        layoutKey={indicatorLayoutKey}
        preset={motionSwitchPreset}
      />
    ) : null
  const overflowItems = hiddenActiveItem
    ? [...topActivityLayout.overflowItems, hiddenActiveItem]
    : topActivityLayout.overflowItems
  const stripItemIds = new Set(topActivityLayout.visibleItems.map((item) => item.id))
  const overflowMenu = overflowItems.length > 0 && (
    <TopActivityOverflowMenu
      items={overflowItems}
      activeTab={effectiveTab}
      onSelect={onSelectTab}
      checksStatus={checksStatus}
      arrangementItems={arrangementItems}
      activityBarPosition={activityBarPosition}
      onChangeActivityBarPosition={onChangeActivityBarPosition}
      isBotPage={isBotPage}
      stripItemIds={stripItemIds}
    />
  )
  if (hasDesktopWindowChrome && placement === 'titlebar') {
    return (
      <div className="flex h-(--app-header-height) min-h-(--app-header-height) items-center overflow-hidden border-b border-sidebar-border right-sidebar-header-inset right-sidebar-header-drag">
        <TooltipProvider>
          <div
            className={cn(
              'ml-auto flex shrink-0 items-center pr-1',
              RIGHT_SIDEBAR_HEADER_NO_DRAG_CLASS_NAME
            )}
          >
            {closeButton}
          </div>
        </TooltipProvider>
      </div>
    )
  }
  return (
    <ContextMenu onOpenChange={setContextMenuOpen}>
      {hasDesktopWindowChrome ? (
        <TooltipProvider>
          <ContextMenuTrigger
            asChild
            onContextMenu={contextPlugin.onContextMenu}
            onPointerDown={contextPlugin.onPointerDown}
          >
            <div
              ref={topActivityStripRef}
              className={RIGHT_SIDEBAR_WINDOWS_TOP_ACTIVITY_STRIP_CLASS_NAME}
            >
              {/* Keep navigation in the body so custom desktop titlebars remain visually native and uncrowded. */}
              <div
                data-motion-target={motionTargetId}
                className={cn('relative flex min-w-0 flex-1 shrink items-center', pillGap)}
              >
                {motionIndicator}
                {tabs}
              </div>
              {overflowMenu}
            </div>
          </ContextMenuTrigger>
        </TooltipProvider>
      ) : (
        <div className="flex h-(--app-header-height) min-h-(--app-header-height) items-center overflow-hidden border-b border-sidebar-border right-sidebar-header-inset right-sidebar-header-drag">
          <TooltipProvider>
            <ContextMenuTrigger
              asChild
              onContextMenu={contextPlugin.onContextMenu}
              onPointerDown={contextPlugin.onPointerDown}
            >
              <div
                ref={topActivityStripRef}
                className={RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_CLASS_NAME}
              >
                <div className={cn('flex min-w-0 shrink', RIGHT_SIDEBAR_HEADER_NO_DRAG_CLASS_NAME)}>
                  {/* Use More for overflow because this narrow titlebar also holds close/window controls. */}
                  <div
                    data-motion-target={motionTargetId}
                    className={cn('relative flex min-w-0 shrink items-center', pillGap)}
                  >
                    {motionIndicator}
                    {tabs}
                  </div>
                  {overflowMenu}
                </div>
              </div>
            </ContextMenuTrigger>
            <div
              className={cn(
                'flex shrink-0 items-center pr-1',
                RIGHT_SIDEBAR_HEADER_NO_DRAG_CLASS_NAME
              )}
            >
              {closeButton}
            </div>
          </TooltipProvider>
        </div>
      )}
      <ActivityBarPositionMenuHost
        open={contextMenuOpen}
        currentPosition={activityBarPosition}
        onChangePosition={onChangeActivityBarPosition}
        pluginKey={contextPlugin.pluginKey}
        itemId={contextPlugin.itemId}
        items={arrangementItems}
        isBotPage={isBotPage}
        stripItemIds={stripItemIds}
      />
    </ContextMenu>
  )
}
