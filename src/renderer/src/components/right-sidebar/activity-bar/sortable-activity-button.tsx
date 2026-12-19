import React from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { ActivityBarButton, type ActivityBarItem } from './activity-bar-buttons'

export function SortableActivityButton({
  item,
  active,
  onClick,
  layout,
  compact
}: {
  layout: 'top' | 'side'
  item: ActivityBarItem
  active: boolean
  onClick: (fromKeyboard: boolean) => void
  compact?: boolean
}): React.JSX.Element {
  const { setNodeRef, setActivatorNodeRef, listeners, transform, transition } = useSortable({
    id: item.id
  })
  return (
    <ActivityBarButton
      item={item}
      active={active}
      onClick={onClick}
      layout={layout}
      compact={compact}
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
