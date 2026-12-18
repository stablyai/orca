import type { DragPointerSession } from './drag-pointer-match'
import type { RootProjectHeaderDrag } from './root-project-header-drop'
import type { PointerEvent } from 'react'

import type {
  ProjectGroupHeaderDragBucketKey,
  ProjectGroupHeaderDragItem,
  ProjectGroupHeaderDragRect
} from './project-group-header-drop'
import { REPO_HEADER_ACTION_SELECTOR } from './project-header-drag-contract'
import type { WorktreeSidebarDragPoint } from './worktree-sidebar-drag-autoscroll'

export type ProjectGroupDragState = {
  draggingGroupId: string | null
  dropIndex: number | null
  dropIndicatorY: number | null
  dropTargetId?: string
  /** How far each other row slides to open the drop gap; only with a floating preview. */
  previewOffsetsById?: ReadonlyMap<string, number>
}

export const INITIAL_PROJECT_GROUP_DRAG_STATE: ProjectGroupDragState = {
  draggingGroupId: null,
  dropIndex: null,
  dropIndicatorY: null
}

type ProjectGroupHeaderDragSource = {
  groupId: string
  parentGroupId: string | null
}

export type ProjectGroupHeaderDropTarget = { id: string; disabled?: boolean }

export type UseProjectGroupHeaderDragArgs = RootProjectHeaderDrag & {
  sidebarProjectGroupHeaderIdsByBucket: ReadonlyMap<
    ProjectGroupHeaderDragBucketKey,
    readonly string[]
  >
  projectGroupById: ReadonlyMap<string, ProjectGroupHeaderDragItem>
  onCommitProjectGroupTabOrder: (groupId: string, tabOrder: number) => void
  getScrollContainer: () => HTMLElement | null
  /** Drag a floating copy of the row, as workspace rows do, rather than lifting it in place. */
  floatingPreview?: boolean
  /** Target drops need a source even when it is the only row in its bucket. */
  allowSingleItemDrag?: boolean
  targetDrop?: {
    resolve: (
      source: ProjectGroupHeaderDragSource,
      point: WorktreeSidebarDragPoint
    ) => ProjectGroupHeaderDropTarget | null
    commit: (source: ProjectGroupHeaderDragSource, targetId: string) => void
  }
  onWindowDrop?: (event: globalThis.PointerEvent, groupId: string) => boolean
}

export type ProjectGroupHeaderDragController = {
  state: ProjectGroupDragState
  onHandlePointerDown: (event: PointerEvent<HTMLElement>, groupId: string) => void
}

export type ProjectGroupHeaderDragSession = DragPointerSession &
  ProjectGroupHeaderDragSource & {
    bucketKey: ProjectGroupHeaderDragBucketKey
    sidebarProjectGroupHeaderIds: readonly string[]
    rootProjectHeaderKeys?: readonly string[]
    rootProjectHeaderHostId?: string
    headerRects: ProjectGroupHeaderDragRect[]
    handleEl: HTMLElement
    startX: number
    startY: number
    point: WorktreeSidebarDragPoint
    promoted: boolean
  }

export const PROJECT_GROUP_HEADER_DRAG_THRESHOLD_PX = 4

const PROJECT_GROUP_HEADER_DRAG_HANDLE_SELECTOR = '[data-project-group-header-drag-handle]'

export function isProjectGroupHeaderDragHandleTarget(
  target: EventTarget | null,
  currentTarget: HTMLElement
): boolean {
  // SVG icons are Elements too; allow dragging by the group icon.
  if (!(target instanceof Element)) {
    return false
  }
  const dragHandle = target.closest(PROJECT_GROUP_HEADER_DRAG_HANDLE_SELECTOR)
  return dragHandle !== null && currentTarget.contains(dragHandle)
}

export function isProjectGroupHeaderActionTarget(
  target: EventTarget | null,
  currentTarget: HTMLElement
): boolean {
  // SVG action icons must not arm a header drag.
  if (!(target instanceof Element) || target === currentTarget) {
    return false
  }
  const action = target.closest(REPO_HEADER_ACTION_SELECTOR)
  return (
    currentTarget.contains(target) &&
    action !== null &&
    !action.matches(PROJECT_GROUP_HEADER_DRAG_HANDLE_SELECTOR)
  )
}
