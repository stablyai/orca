import { useSortable } from '@dnd-kit/sortable'
import type { TabDragItemData } from '../../tab-group/drag/tab-drag-data'

/** A tab's drag handle; a fixed-first tab (a bot's Home) drags to other splits but stays first in its own. */
export function useSortableTabDrag<T extends Pick<TabDragItemData, 'fixedFirst'>>(
  id: string,
  data: T
) {
  const sortable = useSortable({ id, data })
  return {
    attributes: sortable.attributes,
    listeners: sortable.listeners,
    setNodeRef: sortable.setNodeRef
  }
}
