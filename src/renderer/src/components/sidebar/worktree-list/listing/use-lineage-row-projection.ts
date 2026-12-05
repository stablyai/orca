import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { selectDrawsSingleLineWorktreeCards } from '@/store/appearance/worktree-card-style'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import { buildLineageRowProjection, getActiveFamilyRoots } from './lineage-row-projection'
import type { RenderRow } from './render-row'

export function useLineageRowProjection({
  rows,
  groupBy,
  newCardStyle,
  newCardStyleV2 = false,
  activeWorktreeId,
  activeWorkspaceExecutionHostId
}: {
  rows: RenderRow[]
  groupBy: WorktreeGroupBy
  newCardStyle: boolean
  newCardStyleV2?: boolean
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
}) {
  const singleLineCards = useAppStore(selectDrawsSingleLineWorktreeCards)
  const statusLane = useAppStore((s) =>
    newCardStyle && !newCardStyleV2 ? s.worktreeCardProperties.includes('status') : false
  )
  const projection = useMemo(
    () =>
      buildLineageRowProjection(rows, groupBy, newCardStyle, statusLane, {
        v2: newCardStyleV2,
        singleLine: singleLineCards
      }),
    [rows, groupBy, newCardStyle, statusLane, newCardStyleV2, singleLineCards]
  )
  const firstHeaderIndex = useMemo(
    () => rows.findIndex((row) => row.type === 'header' || row.type === 'host-header'),
    [rows]
  )
  const activeFamilyRoots = useMemo(
    () => getActiveFamilyRoots(rows, projection, activeWorktreeId, activeWorkspaceExecutionHostId),
    [activeWorktreeId, activeWorkspaceExecutionHostId, projection, rows]
  )
  return { projection, singleLineCards, activeFamilyRoots, firstHeaderIndex }
}
