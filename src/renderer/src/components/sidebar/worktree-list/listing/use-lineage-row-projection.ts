import { useAppStore } from '@/store'
import { useMemo } from 'react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  composeWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import type { RenderRow } from './render-row'
import { buildLineageRowProjection, type LineageRowProjection } from './lineage-row-projection'

const EMPTY_SUBTREE_RANGES: readonly { start: number; end: number }[] = []
const EMPTY_ACTIVE_FAMILY_ROOTS: ReadonlySet<number> = new Set()

export function useDraggedSubtreeRanges(
  projection: LineageRowProjection,
  identity: string | null
): readonly { start: number; end: number }[] {
  return useMemo(() => {
    if (!identity) {
      return EMPTY_SUBTREE_RANGES
    }
    const occurrences = projection.occurrencesByIdentity.get(identity)
    if (!occurrences || occurrences.length === 0) {
      return EMPTY_SUBTREE_RANGES
    }
    return occurrences.map((start) => ({
      start,
      end: projection.frames[start].end
    }))
  }, [projection, identity])
}

function hasHiddenLineageChildren(row: RenderRow): boolean {
  return (row.type === 'item' || row.type === 'folder-workspace') && row.lineageCollapsed === true
}

export function getActiveFamilyRoots(
  rows: readonly RenderRow[],
  projection: LineageRowProjection,
  activeWorktreeId: string | null,
  activeWorkspaceExecutionHostId: ExecutionHostId | null
): ReadonlySet<number> {
  if (!activeWorktreeId || !projection.hasAnyLineageFamily) {
    return EMPTY_ACTIVE_FAMILY_ROOTS
  }
  const roots = new Set<number>()
  const addRoots = (occurrences: readonly number[]) => {
    for (const index of occurrences) {
      const root = projection.frames[index].root
      // A collapsed family paints its root too: the band keeps the card's own background from
      // handing back and forth when the children are shown or hidden.
      if (projection.frames[root].end > root || hasHiddenLineageChildren(rows[root])) {
        roots.add(root)
      }
    }
  }
  if (activeWorkspaceExecutionHostId) {
    addRoots(
      projection.occurrencesByIdentity.get(
        composeWorktreeHostIdentity(activeWorkspaceExecutionHostId, activeWorktreeId)
      ) ?? []
    )
  } else {
    for (const [identity, occurrences] of projection.occurrencesByIdentity) {
      if (getWorktreeIdFromHostIdentity(identity) === activeWorktreeId) {
        addRoots(occurrences)
      }
    }
  }
  return roots
}

export function useLineageRowProjection(args: {
  rows: RenderRow[]
  groupBy: WorktreeGroupBy
  newCardStyle: boolean
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
}) {
  const { rows, groupBy, newCardStyle, activeWorktreeId, activeWorkspaceExecutionHostId } = args
  const statusLane = useAppStore((s) =>
    newCardStyle ? s.worktreeCardProperties.includes('status') : false
  )
  const projection = useMemo(
    () => buildLineageRowProjection(rows, groupBy, newCardStyle, statusLane),
    [rows, groupBy, newCardStyle, statusLane]
  )
  const firstHeaderIndex = useMemo(
    () => rows.findIndex((row) => row.type === 'header' || row.type === 'host-header'),
    [rows]
  )
  const activeFamilyRoots = useMemo(
    () => getActiveFamilyRoots(rows, projection, activeWorktreeId, activeWorkspaceExecutionHostId),
    [activeWorktreeId, activeWorkspaceExecutionHostId, projection, rows]
  )
  return { projection, activeFamilyRoots, firstHeaderIndex }
}
