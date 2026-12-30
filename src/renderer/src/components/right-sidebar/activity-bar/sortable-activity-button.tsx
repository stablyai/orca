import React, { useEffect } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import type { HostButtonMotionEffects } from '@/components/motion/use-host-button-motion'
import { ActivityBarButton, type ActivityBarItem } from './activity-bar-buttons'

export function SortableActivityButton({
  item,
  active,
  onClick,
  statusIndicator,
  layout,
  compact = false,
  showIndicator,
  motionEffects,
  onDragStateChange
}: {
  layout: 'top' | 'side'
  item: ActivityBarItem
  active: boolean
  onClick: (fromKeyboard: boolean) => void
  statusIndicator?: 'success' | 'failure' | 'pending' | 'neutral' | 'cancelled' | null
  compact?: boolean
  showIndicator?: boolean
  motionEffects?: HostButtonMotionEffects
  onDragStateChange?: (itemId: ActivityBarItem['id'], dragging: boolean) => void
}): React.JSX.Element {
  const { setNodeRef, setActivatorNodeRef, listeners, transform, transition, isDragging } =
    useSortable({
      id: item.id
    })
  useEffect(() => {
    onDragStateChange?.(item.id, isDragging)
    return () => {
      if (isDragging) {
        onDragStateChange?.(item.id, false)
      }
    }
  }, [isDragging, item.id, onDragStateChange])
  return (
    <ActivityBarButton
      item={item}
      active={active}
      onClick={onClick}
      layout={layout}
      statusIndicator={statusIndicator}
      compact={compact}
      showIndicator={showIndicator}
      motionEffects={motionEffects}
      dragging={isDragging}
      buttonProps={{
        ...listeners,
        ref: (node) => {
          setNodeRef(node)
          setActivatorNodeRef(node)
        },
        style: {
          transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
          transition
        }
      }}
    />
  )
}
