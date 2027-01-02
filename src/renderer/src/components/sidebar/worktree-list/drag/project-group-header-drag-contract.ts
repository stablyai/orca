import type { WindowDrop } from '@/lib/workspace/ownership/window-drop-answer'
import type { DragPointerSession } from './drag-pointer-match'
import type { RootProjectHeaderDrag } from './root-project-header-drop'
import type { PointerEvent, RefObject } from 'react'
import type { WindowDropHighlightSource } from '@/lib/workspace/ownership/window-drop'

import type {
  ProjectGroupHeaderDragBucketKey,
  ProjectGroupHeaderDragItem,
  ProjectGroupHeaderDragRect
} from './project-group-header-drop'
import type { SidebarDragPreview } from '@/lib/dom/worktree-sidebar-pointer-drag-dom'
import { REPO_HEADER_ACTION_SELECTOR } from './project-header-drag-contract'

export type ProjectGroupDragState = {
  draggingGroupId: string | null
  dropIndex: number | null
  dropIndicatorY: number | null
  /** How far each other row slides to open the drop gap; only with a floating preview. */
  previewOffsetsById?: ReadonlyMap<string, number>
}

export const INITIAL_PROJECT_GROUP_DRAG_STATE: ProjectGroupDragState = {
  draggingGroupId: null,
  dropIndex: null,
  dropIndicatorY: null
}

export type DragPoint = Pick<globalThis.PointerEvent, 'clientX' | 'clientY'>

export type UseProjectGroupHeaderDragArgs = RootProjectHeaderDrag & {
  /** False when the list ranks itself, so a header can only go to another window. */
  canReorder?: boolean
  sidebarProjectGroupHeaderIdsByBucket: ReadonlyMap<
    ProjectGroupHeaderDragBucketKey,
    readonly string[]
  >
  projectGroupById: ReadonlyMap<string, ProjectGroupHeaderDragItem>
  /** Gets every listed sibling in its new order. */
  onCommitHeaderOrder: (orderedIds: readonly string[], draggedId: string) => void
  getScrollContainer: () => HTMLElement | null
  /** Drag a floating copy of the row, as workspace rows do, rather than lifting it in place. */
  floatingPreview?: boolean
  getLiftedRow?: () => SidebarDragPreview | undefined
  /** Truthy when it took the drop; the drop while another window is still taking it. */
  onWindowDrop?: (event: globalThis.PointerEvent, groupId: string) => boolean | WindowDrop
  getWindowDropSource?: (groupId: string) => WindowDropHighlightSource | null
  /** Sees every move and frame first; true when it finds the drop itself. */
  placeDrag?: (point: DragPoint) => boolean
}

export type ProjectGroupHeaderDragController = {
  state: ProjectGroupDragState
  sessionRef: RefObject<DragPointerSession | null>
  onHandlePointerDown: (
    event: PointerEvent<HTMLElement>,
    groupId: string
  ) => ProjectGroupHeaderDragSession | null
}

export type ProjectGroupHeaderDragSession = DragPointerSession & {
  groupId: string
  bucketKey: ProjectGroupHeaderDragBucketKey
  sidebarProjectGroupHeaderIds: readonly string[]
  rootProjectHeaderKeys?: readonly string[]
  rootProjectHeaderHostId?: string
  headerRects: ProjectGroupHeaderDragRect[]
  handleEl: HTMLElement
  startX: number
  startY: number
  latestPoint: DragPoint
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
  return currentTarget.contains(target) && target.closest(REPO_HEADER_ACTION_SELECTOR) !== null
}
