import React, { useState } from 'react'
import { DragOverlay } from '@dnd-kit/core'
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable'
import type {
  ActiveRightSidebarTab,
  ActivityBarPosition
} from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { CheckStatus as CoarseCheckStatus } from '../../../../../shared/github/pull-requests/pull-request-types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { TopActivityOverflowMenu, type ActivityBarItem } from './activity-bar-buttons'
import { SortableActivityButton } from './sortable-activity-button'
import { ActivityBarPositionMenuHost } from './lazy-activity-bar-position-menu'
import { useActivityBarContextPlugin } from './use-activity-bar-context-plugin'

type CheckStatus = CoarseCheckStatus | 'cancelled'

export function RightSidebarSideActivityBar({
  visibleItems,
  visibleItemIds,
  orderedItems,
  effectiveTab,
  onSelectTab,
  checksStatus,
  hiddenActiveItem,
  activityBarPosition,
  onChangeActivityBarPosition,
  isBotPage
}: {
  visibleItems: ActivityBarItem[]
  visibleItemIds: string[]
  orderedItems: ActivityBarItem[]
  effectiveTab: ActiveRightSidebarTab
  onSelectTab: (tab: ActiveRightSidebarTab, fromKeyboard: boolean) => void
  checksStatus: CheckStatus | null
  hiddenActiveItem?: ActivityBarItem
  activityBarPosition: ActivityBarPosition
  onChangeActivityBarPosition: (position: ActivityBarPosition) => void
  isBotPage: boolean
}): React.JSX.Element {
  const contextPlugin = useActivityBarContextPlugin()
  const [sideContextMenuOpen, setSideContextMenuOpen] = useState(false)

  return (
    <ContextMenu onOpenChange={setSideContextMenuOpen}>
      <ContextMenuTrigger
        asChild
        onContextMenu={contextPlugin.onContextMenu}
        onPointerDown={contextPlugin.onPointerDown}
      >
        <div className="flex flex-col items-center w-10 min-w-[40px] bg-app-canvas side-activity-bar-windows-inset">
          <TooltipProvider>
            <SortableContext items={visibleItemIds} strategy={verticalListSortingStrategy}>
              {visibleItems.map((item) => (
                <SortableActivityButton
                  key={item.id}
                  item={item}
                  layout="side"
                  active={effectiveTab === item.id}
                  onClick={(fromKeyboard) => onSelectTab(item.id, fromKeyboard)}
                  statusIndicator={item.id === 'checks' ? checksStatus : null}
                />
              ))}
            </SortableContext>
            {hiddenActiveItem && (
              <TopActivityOverflowMenu
                items={[hiddenActiveItem]}
                activeTab={effectiveTab}
                onSelect={onSelectTab}
                checksStatus={checksStatus}
                arrangementItems={orderedItems}
                activityBarPosition={activityBarPosition}
                onChangeActivityBarPosition={onChangeActivityBarPosition}
                isBotPage={isBotPage}
              />
            )}
          </TooltipProvider>
        </div>
      </ContextMenuTrigger>
      <ActivityBarPositionMenuHost
        open={sideContextMenuOpen}
        currentPosition={activityBarPosition}
        onChangePosition={onChangeActivityBarPosition}
        pluginKey={contextPlugin.pluginKey}
        itemId={contextPlugin.itemId}
        items={orderedItems}
        isBotPage={isBotPage}
      />
    </ContextMenu>
  )
}

export function RightSidebarDragOverlay({
  activeDragItem
}: {
  activeDragItem: ActivityBarItem | undefined
}): React.JSX.Element {
  return (
    <DragOverlay dropAnimation={null}>
      {activeDragItem ? (
        <div className="pointer-events-none flex items-center gap-1.5 rounded-md border border-sidebar-border bg-popover px-2 py-1 text-xs font-medium text-popover-foreground shadow-md">
          <activeDragItem.icon size={14} />
          <span>{activeDragItem.accessibleTitle ?? activeDragItem.title}</span>
        </div>
      ) : null}
    </DragOverlay>
  )
}
