import React from 'react'
import { useDroppable } from '@dnd-kit/core'
import { SplitSquareVertical } from 'lucide-react'
import type { ActiveRightSidebarTab } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

export const RIGHT_SIDEBAR_DROP_TOP_ID = 'right-sidebar-split-drop:top'
export const RIGHT_SIDEBAR_DROP_BOTTOM_ID = 'right-sidebar-split-drop:bottom'

export function parseRightSidebarSplitDropId(id: string): 'top' | 'bottom' | null {
  if (id === RIGHT_SIDEBAR_DROP_TOP_ID) {
    return 'top'
  }
  if (id === RIGHT_SIDEBAR_DROP_BOTTOM_ID) {
    return 'bottom'
  }
  return null
}

function SplitDropTarget({
  id,
  label,
  className
}: {
  id: string
  label: string
  className: string
}): React.JSX.Element {
  const { setNodeRef, isOver } = useDroppable({ id })
  return (
    <div
      ref={setNodeRef}
      data-right-sidebar-drop-zone={id}
      data-drop-over={isOver ? '' : undefined}
      className={cn(
        'pointer-events-auto flex items-center justify-center p-2 transition-colors motion-reduce:transition-none',
        className
      )}
    >
      <div
        className={cn(
          'flex h-full w-full flex-col items-center justify-center gap-1.5 rounded-md border border-dashed text-xs font-medium transition-colors motion-reduce:transition-none',
          isOver
            ? 'border-ring bg-[color-mix(in_srgb,var(--accent)_75%,transparent)] text-foreground'
            : 'border-sidebar-border bg-[color-mix(in_srgb,var(--sidebar)_70%,transparent)] text-muted-foreground'
        )}
      >
        <SplitSquareVertical className="size-4" />
        <span>{label}</span>
      </div>
    </div>
  )
}

/** Drop overlay shown inside the right-sidebar panel card while dragging an activity-bar tab. */
export function RightSidebarSplitDropZones({
  activeDragTab,
  primaryTab,
  secondaryTab
}: {
  activeDragTab: ActiveRightSidebarTab | null
  primaryTab: ActiveRightSidebarTab
  secondaryTab: ActiveRightSidebarTab | null
}): React.JSX.Element | null {
  const t = useTranslate()
  if (activeDragTab === null) {
    return null
  }
  const isSplit = secondaryTab !== null
  // Unsplit: dragging the already-open sole tab into its own panel is a no-op.
  if (!isSplit && activeDragTab === primaryTab) {
    return null
  }

  return (
    <div
      data-right-sidebar-split-drop-overlay=""
      className="pointer-events-none absolute inset-0 z-30 flex flex-col"
    >
      {isSplit ? (
        <>
          <SplitDropTarget
            id={RIGHT_SIDEBAR_DROP_TOP_ID}
            label={
              activeDragTab === secondaryTab
                ? t('auto.components.right.sidebar.split.dropToSwapTop', 'Drop to swap with top')
                : t('auto.components.right.sidebar.split.dropToOpenTop', 'Drop to open on top')
            }
            className="flex-1"
          />
          <SplitDropTarget
            id={RIGHT_SIDEBAR_DROP_BOTTOM_ID}
            label={
              activeDragTab === primaryTab
                ? t(
                    'auto.components.right.sidebar.split.dropToSwapBottom',
                    'Drop to swap with bottom'
                  )
                : t(
                    'auto.components.right.sidebar.split.dropToOpenBottom',
                    'Drop to open on bottom'
                  )
            }
            className="flex-1"
          />
        </>
      ) : (
        <>
          <div className="flex-1" />
          <SplitDropTarget
            id={RIGHT_SIDEBAR_DROP_BOTTOM_ID}
            label={t('auto.components.right.sidebar.split.dropToSplitBelow', 'Drop to split below')}
            className="flex-1"
          />
        </>
      )}
    </div>
  )
}
