import { useSortable } from '@dnd-kit/sortable'
import type { TabDragItemData } from '../../tab-group/drag/tab-drag-data'

/** A tab's drag handle; a fixed-first tab (a bot's Home) stays put but still takes drops. */
export function useSortableTabDrag<T extends Pick<TabDragItemData, 'fixedFirst'>>(
  id: string,
  data: T
) {
  return useSortable({
    id,
    disabled: { draggable: data.fixedFirst === true, droppable: false },
    data
  })
}
