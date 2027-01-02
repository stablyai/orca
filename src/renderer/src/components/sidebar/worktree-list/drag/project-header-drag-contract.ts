import type { DragPointerSession } from './drag-pointer-match'
import type { DragPoint } from './project-group-header-drag-contract'
import type { RootProjectHeaderDrag } from './root-project-header-drop'
import type { PointerEvent } from 'react'

import type { ProjectHeaderDragBucketKey, ProjectHeaderDragRect } from './project-header-drop'
import type { ProjectHeaderGroupMove } from './project-header-group-move'
import type { Repo } from '../../../../../../shared/repository/repo-types'

export type RepoDragState = {
  draggingRepoId: string | null
  dropIndex: number | null
  dropIndicatorY: number | null
  /** Render row of the header of the group occurrence the drop joins; only it shows the target. */
  dropTargetHeaderRowIndex: number | null
  /** Scroll-content span lit as the drop target. */
  dropRegionTop: number | null
  dropRegionBottom: number | null
}

export const INITIAL_REPO_DRAG_STATE: RepoDragState = {
  draggingRepoId: null,
  dropIndex: null,
  dropIndicatorY: null,
  dropTargetHeaderRowIndex: null,
  dropRegionTop: null,
  dropRegionBottom: null
}

export type UseRepoHeaderDragArgs = RootProjectHeaderDrag & {
  /** False when the list has its own order: a project can then only be dragged to another window. */
  canReorder: boolean
  orderedRepoIds: string[]
  sidebarRepoHeaderIdsByBucket: ReadonlyMap<ProjectHeaderDragBucketKey, readonly string[]>
  repoById: ReadonlyMap<string, Repo>
  getLiveRepos: () => readonly Repo[]
  usesProjectGroupOrdering: boolean
  /** Present when projects can move between project groups by drag. */
  groupMove?: ProjectHeaderGroupMove
  onCommitRepoOrder: (orderedIds: string[]) => void
  onCommitProjectGroupOrder: (project: Repo, projectGroupId: string | null, order?: number) => void
  getScrollContainer: () => HTMLElement | null
}

export type RepoHeaderDragController = {
  state: RepoDragState
  onHandlePointerDown: (event: PointerEvent<HTMLElement>, repo: Repo) => void
}

export type ProjectHeaderDragSession = DragPointerSession & {
  // Why the row, not its id: a twin on another host shares the id.
  repo: Repo
  bucketKey: ProjectHeaderDragBucketKey
  sidebarRepoHeaderIds: readonly string[]
  rootProjectHeaderKeys?: readonly string[]
  rootProjectHeaderHostId?: string
  /** Innermost project group around the dragged header in the rendered list. */
  sourceGroupId: string | null
  /** Host section the dragged header sits in, when the list is split by host. */
  sourceHostId?: string
  headerRects: ProjectHeaderDragRect[]
  handleEl: HTMLElement
  startX: number
  startY: number
  latestPoint: DragPoint
  promoted: boolean
}

export const PROJECT_HEADER_DRAG_THRESHOLD_PX = 4

const REPO_HEADER_DRAG_HANDLE_SELECTOR = '[data-repo-header-drag-handle]'

// Shared with project-group headers: both reuse ProjectHeaderActions markup.
export const REPO_HEADER_ACTION_SELECTOR =
  '[data-repo-header-actions], [data-repo-header-action], [data-repo-header-collapse-affordance], button, a, input, textarea, select, [contenteditable=""], [contenteditable="true"]'

export function isProjectHeaderDragHandleTarget(
  target: EventTarget | null,
  currentTarget: HTMLElement
): boolean {
  // SVG icons are Elements too; allow dragging by the project icon.
  if (!(target instanceof Element)) {
    return false
  }
  const dragHandle = target.closest(REPO_HEADER_DRAG_HANDLE_SELECTOR)
  return dragHandle !== null && currentTarget.contains(dragHandle)
}

export function isRepoHeaderActionTarget(
  target: EventTarget | null,
  currentTarget: HTMLElement
): boolean {
  // SVG action icons must not arm a header drag.
  if (!(target instanceof Element) || target === currentTarget) {
    return false
  }
  return currentTarget.contains(target) && target.closest(REPO_HEADER_ACTION_SELECTOR) !== null
}
