import type React from 'react'
import type { GroupHeaderRow, WorktreeGroupBy } from '#shared/sidebar-list/row-types'
import type { WorktreeSidebarHeaderDrag } from '../drag/use-header-drag'

export type SectionHeaderTagDrag = {
  /** The tag's spelling; Untagged and every non-tag header have none. */
  tagLabel: string | undefined
  isDraggable: boolean
  isDragging: boolean
  onPointerDown: ((event: React.PointerEvent<HTMLElement>) => void) | undefined
}

/** How a tag header takes part in manual tag-section ordering. */
export function sectionHeaderTagDrag(
  row: GroupHeaderRow,
  groupBy: WorktreeGroupBy,
  headerDrag: WorktreeSidebarHeaderDrag
): SectionHeaderTagDrag {
  const tagLabel = groupBy === 'tag' && row.icon.kind === 'tag' ? row.label : undefined
  const isDraggable = headerDrag.canReorderTagHeaders && tagLabel !== undefined
  return {
    tagLabel,
    isDraggable,
    isDragging: isDraggable && headerDrag.tagDrag.state.draggingId === tagLabel,
    onPointerDown:
      isDraggable && tagLabel
        ? (event) => headerDrag.tagDrag.onHandlePointerDown(event, tagLabel)
        : undefined
  }
}
