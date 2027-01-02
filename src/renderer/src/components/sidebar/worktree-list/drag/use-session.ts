import { useCallback, useMemo, useRef } from 'react'
import type React from 'react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorkspaceStatus } from '../../../../../../shared/worktree/types'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { WORKTREE_SIDEBAR_VIRTUAL_ROW_GAP } from '../viewport/virtual-rows'
import { getWorkspaceStatusGroupKey } from '../../../../../../shared/workspace/status/workspace-statuses'
import { expandDraggedWorktreeIdsForVisibleLineage } from './worktree-manual-order'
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
import { getNaturalWorktreeKeys } from '../listing/natural-worktree-keys'
import {
  composeWorktreeHostIdentity,
  getWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import type { DraggedWorktreeCopies } from './dragged-worktree-copies'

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

type WorktreeLineageDragInputRow =
  | { type: 'folder-workspace'; key: string }
  | {
      type: 'item'
      rowKey: string
      sectionKey: string
      worktree: { id: string; hostId?: ExecutionHostId }
      depth: number
    }
  | { type: Exclude<HostSectionRow['type'], 'item' | 'folder-workspace'> }

/** Visible lineage rows for drag expansion, preferring the source drag group when scoped. */
export function getWorktreeLineageDragRows(args: {
  rows: readonly WorktreeLineageDragInputRow[]
  groupKeyByRowKey: ReadonlyMap<string, string>
  sourceGroupKey?: string
  byHostIdentity?: boolean
}): { worktreeId: string; depth: number }[] {
  const { rows, groupKeyByRowKey, sourceGroupKey, byHostIdentity = false } = args
  let sourceGroupIdentities: Set<string> | undefined
  if (sourceGroupKey !== undefined) {
    sourceGroupIdentities = new Set<string>()
    for (const row of rows) {
      if (row.type === 'item' && groupKeyByRowKey.get(row.rowKey) === sourceGroupKey) {
        sourceGroupIdentities.add(getWorktreeHostIdentity(row.worktree))
      }
    }
  }
  let naturalDragWorktreeKeys: Set<string> | undefined
  const lineageRows: { worktreeId: string; depth: number }[] = []
  for (const row of rows) {
    if (row.type === 'folder-workspace') {
      // Folder rows break lineage runs without matching dragged worktree ids or host identities.
      lineageRows.push({ worktreeId: row.key, depth: 0 })
      continue
    }
    if (row.type !== 'item') {
      continue
    }
    const identity = getWorktreeHostIdentity(row.worktree)
    const inSourceGroup =
      sourceGroupKey !== undefined && groupKeyByRowKey.get(row.rowKey) === sourceGroupKey
    if (!inSourceGroup) {
      if (sourceGroupIdentities?.has(identity)) {
        continue
      }
      if (row.sectionKey === PINNED_GROUP_KEY) {
        naturalDragWorktreeKeys ??= getNaturalWorktreeKeys(rows)
        if (naturalDragWorktreeKeys.has(identity)) {
          continue
        }
      }
    }
    lineageRows.push({
      worktreeId: byHostIdentity ? identity : row.worktree.id,
      depth: row.depth
    })
  }
  return lineageRows
}

export type WorktreeDragSession = ReturnType<typeof useWorktreeDragSession>

export function useWorktreeDragSession(args: {
  rows: HostSectionRow[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  geometry: WorktreeRowGeometry
}) {
  const { rows, scrollRef, geometry } = args
  const { getRects, getUnits, groupKeyByRowKey } = geometry
  const worktreeDragSessionRef = useRef<WorktreeSidebarDragSession | null>(null)
  // Units follow the dragged card; drop commits read them before the session clears.
  const getWorktreeDragUnitGroups = useCallback(
    () => getUnits(worktreeDragSessionRef.current?.draggingWorktreeId ?? null),
    [getUnits]
  )
  // Hold cross-group drop anchors separately so expanding target cards cannot move the line under a still pointer.
  const statusDropAnchorsRef = useRef<Map<string, WorktreeSidebarDropAnchor>>(new Map())

  const getWorktreeDragGroupsCb = useCallback(() => getCachedWorktreeDragGroups(rows), [rows])
  const getLineageDragRows = useCallback(
    (sourceGroupKey?: string, byHostIdentity = false) =>
      getWorktreeLineageDragRows({ rows, groupKeyByRowKey, sourceGroupKey, byHostIdentity }),
    [groupKeyByRowKey, rows]
  )
  const getReorderDraggedIds = useCallback(
    (draggedIds: readonly string[]) =>
      expandDraggedWorktreeIdsForVisibleLineage(getLineageDragRows(), draggedIds),
    [getLineageDragRows]
  )
  // Why by identity: by id, a dragged twin would also pull in its other-host copy's children.
  const getReorderDraggedCopies = useCallback(
    (copies: DraggedWorktreeCopies, sourceGroupKey?: string): DraggedWorktreeCopies =>
      expandDraggedWorktreeIdsForVisibleLineage(
        getLineageDragRows(sourceGroupKey, true),
        copies.map((copy) => composeWorktreeHostIdentity(copy.hostId, copy.id))
      ).map((identity) => ({
        id: getWorktreeIdFromHostIdentity(identity),
        hostId: getExecutionHostIdFromWorktreeHostIdentity(identity)
      })),
    [getLineageDragRows]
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
      const preview = computeWorktreeSidebarDropPreview({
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
      return preview ? { ...preview, dropGroupKey: dropArgs.groupKey } : null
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
      return preview
    },
    [computeWorktreeDropForGroup, scrollRef, getRects]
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
