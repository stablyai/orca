import { useCallback, useMemo, useRef } from 'react'
import type React from 'react'
import type { WorkspaceStatus } from '../../../../../../shared/worktree/types'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { getFolderWorkspaceWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { WORKTREE_SIDEBAR_VIRTUAL_ROW_GAP } from '../viewport/virtual-rows'
import { getWorkspaceStatusGroupKey } from '../../../../../../shared/workspace/status/workspace-statuses'
import { expandDraggedWorktreeIdsForVisibleLineage } from './worktree-manual-order'
import { getFullDropIndexForWorktreeDragUnit } from './worktree-drag-units'
import type { WorktreeRowGeometry } from '../viewport/use-row-geometry'
import {
  refreshWorktreeSidebarDragSession,
  type WorktreeSidebarDragRect,
  type WorktreeSidebarDragSession
} from './worktree-sidebar-drag-autoscroll'
import {
  shouldReevaluateWorktreeSidebarDropAnchor,
  type WorktreeSidebarDragGrab,
  type WorktreeSidebarDropAnchor
} from './worktree-sidebar-drag-geometry'
import {
  computeWorktreeSidebarDropPreview,
  type WorktreeSidebarDropPreview
} from './worktree-sidebar-drop-preview'
import {
  getDragGroupHostHeaderKey,
  getWorktreeDragGroups,
  hasSidebarDragDropTarget,
  hostScopedDragGroupKey
} from './groups'
import type { WorktreeItemRow } from '../listing/renderable-rows'
import { forEachRenderedWorkspaceRow } from '../navigation/worktree-sidebar-row-preference'
import { expandDraggedCopies, type DraggedWorktreeCopies } from './dragged-worktree-copies'

export type WorktreeStatusDropRequest = {
  pointerY: number
  status: WorkspaceStatus
  /** Host identities, as the sidebar's drag groups key their members. */
  draggedKeys: readonly string[]
}

const dragGroupsCache = new WeakMap<HostSectionRow[], ReturnType<typeof getWorktreeDragGroups>>()

function getCachedWorktreeDragGroups(rows: HostSectionRow[]) {
  let cached = dragGroupsCache.get(rows)
  if (!cached) {
    cached = getWorktreeDragGroups(rows)
    dragGroupsCache.set(rows, cached)
  }
  return cached
}

export type WorktreeDragSession = ReturnType<typeof useWorktreeDragSession>

export function useWorktreeDragSession(args: {
  rows: HostSectionRow[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  geometry: WorktreeRowGeometry
}) {
  const { rows, scrollRef, geometry } = args
  const { getRects, getUnits } = geometry
  const worktreeDragSessionRef = useRef<WorktreeSidebarDragSession | null>(null)
  // Units follow the dragged card; drop commits read them before the session clears.
  const getWorktreeDragUnitGroups = useCallback(
    () => getUnits(worktreeDragSessionRef.current?.draggingWorktreeId ?? null),
    [getUnits]
  )
  // Hold cross-group drop anchors separately so expanding target cards cannot move the line under a still pointer.
  const statusDropAnchorsRef = useRef<Map<string, WorktreeSidebarDropAnchor>>(new Map())

  const getWorktreeDragGroupsCb = useCallback(() => getCachedWorktreeDragGroups(rows), [rows])
  const getWorktreeLineageDragRows = useCallback(() => {
    const lineageRows: {
      worktreeId: string
      worktree: WorktreeItemRow['worktree']
      depth: number
    }[] = []
    const append = (worktree: WorktreeItemRow['worktree'], depth: number) => {
      lineageRows.push({ worktreeId: worktree.id, worktree, depth })
    }
    // Keep folder parents in the depth scan so their children cannot attach to a preceding Git row.
    forEachRenderedWorkspaceRow(
      rows,
      'duplicate-in-groups',
      (row) => append(row.worktree, row.depth),
      (row) => append(getFolderWorkspaceWorktree(row.folderWorkspace), row.depth)
    )
    return lineageRows
  }, [rows])
  const getReorderDraggedIds = useCallback(
    (draggedIds: readonly string[]) =>
      expandDraggedWorktreeIdsForVisibleLineage(getWorktreeLineageDragRows(), draggedIds),
    [getWorktreeLineageDragRows]
  )
  // Why by identity: by id, a dragged twin would also pull in its other-host copy's children.
  const getReorderDraggedCopies = useCallback(
    (copies: DraggedWorktreeCopies) => expandDraggedCopies(getWorktreeLineageDragRows(), copies),
    [getWorktreeLineageDragRows]
  )
  const getReorderUnitDraggedKeys = useCallback(
    (sourceGroupKey: string, reorderDraggedKeys: readonly string[], draggingWorktreeId: string) => {
      const group = getUnits(draggingWorktreeId).find(
        (candidate) => candidate.key === sourceGroupKey
      )
      if (!group) {
        return reorderDraggedKeys
      }
      const unitKeys = new Set(group.worktreeIds)
      const filtered = reorderDraggedKeys.filter((key) => unitKeys.has(key))
      return filtered.length > 0 ? filtered : reorderDraggedKeys
    },
    [getUnits]
  )
  const { groupKeyByRowKey } = geometry
  const refreshWorktreeDragSession = useCallback((): boolean => {
    const session = worktreeDragSessionRef.current
    const container = scrollRef.current
    if (!session || !container) {
      return false
    }

    const refreshedSession = refreshWorktreeSidebarDragSession({
      session,
      groups: getWorktreeDragGroupsCb(),
      unitGroups: getUnits(session.draggingWorktreeId),
      rects: getRects(
        session.sourceGroupKey,
        session.reorderUnitDraggedKeys,
        session.draggingWorktreeId
      )
    })
    worktreeDragSessionRef.current = refreshedSession
    return refreshedSession !== null
  }, [scrollRef, getWorktreeDragGroupsCb, getUnits, getRects])
  const computeWorktreeDropForGroup = useCallback(
    (dropArgs: {
      pointerY: number
      groupKey: string
      rects: readonly WorktreeSidebarDragRect[]
      draggedIds: readonly string[]
      draggingWorktreeId?: string | null
      grab?: WorktreeSidebarDragGrab | null
      anchor?: WorktreeSidebarDropAnchor | null
    }): WorktreeSidebarDropPreview | null => {
      const container = scrollRef.current
      if (!container) {
        return null
      }
      const group = getUnits(dropArgs.draggingWorktreeId ?? null).find(
        (candidate) => candidate.key === dropArgs.groupKey
      )
      if (!group) {
        return null
      }
      const containerRect = container.getBoundingClientRect()
      return computeWorktreeSidebarDropPreview({
        pointerY: dropArgs.pointerY,
        containerTop: containerRect.top,
        scrollTop: container.scrollTop,
        rects: dropArgs.rects,
        groupIds: group.worktreeIds,
        lifts: worktreeDragSessionRef.current?.lifts,
        draggedIds: dropArgs.draggedIds,
        draggingWorktreeId: dropArgs.draggingWorktreeId,
        fallbackGap: WORKTREE_SIDEBAR_VIRTUAL_ROW_GAP,
        grab: dropArgs.grab,
        anchor: dropArgs.anchor
      })
    },
    [scrollRef, getUnits]
  )
  const computeWorktreeDrop = useCallback(
    (pointerY: number): WorktreeSidebarDropPreview | null => {
      const session = worktreeDragSessionRef.current
      const container = scrollRef.current
      if (!session || !container) {
        return null
      }
      const scrollTop = container.scrollTop
      // Reevaluate only on pointer/scroll movement so card growth cannot change a stationary drop target.
      const anchor = shouldReevaluateWorktreeSidebarDropAnchor({
        anchor: session.anchor,
        pointerY,
        scrollTop
      })
        ? null
        : session.anchor
      const preview = computeWorktreeDropForGroup({
        pointerY,
        groupKey: session.sourceGroupKey,
        rects: session.rects,
        draggedIds: session.reorderUnitDraggedKeys,
        draggingWorktreeId: session.draggingWorktreeId,
        grab: session.grab,
        anchor
      })
      worktreeDragSessionRef.current = {
        ...session,
        anchor: preview ? { beforeWorktreeId: preview.dropAnchorId, pointerY, scrollTop } : null
      }
      return preview
    },
    [computeWorktreeDropForGroup, scrollRef]
  )
  const computeWorktreeStatusDrop = useCallback(
    (request: WorktreeStatusDropRequest): WorktreeSidebarDropPreview | null => {
      const container = scrollRef.current
      if (!container) {
        return null
      }
      const session = worktreeDragSessionRef.current
      const groupKey = hostScopedDragGroupKey(
        getWorkspaceStatusGroupKey(request.status),
        session ? getDragGroupHostHeaderKey(session.sourceGroupKey) : null
      )
      const scrollTop = container.scrollTop
      const heldAnchor = statusDropAnchorsRef.current.get(groupKey) ?? null
      const anchor = shouldReevaluateWorktreeSidebarDropAnchor({
        anchor: heldAnchor,
        pointerY: request.pointerY,
        scrollTop
      })
        ? null
        : heldAnchor
      const preview = computeWorktreeDropForGroup({
        pointerY: request.pointerY,
        groupKey,
        rects: getRects(groupKey, [], session?.draggingWorktreeId ?? null),
        draggedIds: request.draggedKeys,
        draggingWorktreeId: session?.draggingWorktreeId ?? null,
        grab: session?.grab ?? null,
        anchor
      })
      if (preview) {
        statusDropAnchorsRef.current.set(groupKey, {
          beforeWorktreeId: preview.dropAnchorId,
          pointerY: request.pointerY,
          scrollTop
        })
      } else {
        statusDropAnchorsRef.current.delete(groupKey)
      }
      return (
        preview && {
          ...preview,
          dropIndex: getFullDropIndexForWorktreeDragUnit({
            groups: getWorktreeDragUnitGroups(),
            sourceGroupKey: groupKey,
            dropIndex: preview.dropIndex
          })
        }
      )
    },
    [computeWorktreeDropForGroup, scrollRef, getRects, getWorktreeDragUnitGroups]
  )

  const hasSidebarDropTarget = useCallback(
    (sourceGroupKey: string): boolean =>
      hasSidebarDragDropTarget(rows, getWorktreeDragGroupsCb(), sourceGroupKey),
    [getWorktreeDragGroupsCb, rows]
  )

  // Keep session callback identity stable for memoized cards.
  return useMemo(
    () => ({
      getRects,
      worktreeDragSessionRef,
      statusDropAnchorsRef,
      getWorktreeDragGroups: getWorktreeDragGroupsCb,
      getWorktreeDragUnitGroups,
      hasSidebarDropTarget,
      groupKeyByRowKey,
      getReorderDraggedIds,
      getReorderDraggedCopies,
      getReorderUnitDraggedKeys,
      refreshWorktreeDragSession,
      computeWorktreeDrop,
      computeWorktreeStatusDrop
    }),
    [
      getRects,
      computeWorktreeDrop,
      computeWorktreeStatusDrop,
      getReorderDraggedCopies,
      getReorderDraggedIds,
      getReorderUnitDraggedKeys,
      groupKeyByRowKey,
      hasSidebarDropTarget,
      refreshWorktreeDragSession,
      getWorktreeDragGroupsCb,
      getWorktreeDragUnitGroups
    ]
  )
}
