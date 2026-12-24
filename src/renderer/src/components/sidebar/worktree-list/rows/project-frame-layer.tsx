import React from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { cn } from '@/lib/class-names'
import { isLiftedRowKey } from '@/lib/list-interaction/lifted-virtual-rows'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { isWorkspaceItemRow } from '../listing/renderable-rows'
import { getWorktreeVirtualRowTransform } from '../viewport/virtual-rows'
import { ProjectFrameEdge } from './project-frame'
import type { WorktreeVirtualRowContext } from './virtual-row-dispatch'

export function getItemPreviewOffset(
  ctx: WorktreeVirtualRowContext,
  index: number,
  itemKey: string | null
): number {
  return (
    (itemKey
      ? ctx.worktreeDragState.previewOffsetsByWorktreeId.get(
          ctx.dragUnitsByRow.get(index)?.identity ?? itemKey
        )
      : 0) ?? 0
  )
}

/** Project tree: workspace rows' card slices, painted below the active family's backdrop. */
export function renderWorkspaceRowFrames(
  ctx: WorktreeVirtualRowContext,
  virtualItems: readonly VirtualItem[]
): React.JSX.Element[] | null {
  if (!ctx.projectFrames) {
    return null
  }
  return virtualItems.flatMap((vItem) => {
    const row = ctx.renderRows[vItem.index]
    const piece = ctx.projectFrames?.get(vItem.index)
    if (!piece || !row || !isWorkspaceItemRow(row) || isLiftedRowKey(vItem.key)) {
      return []
    }
    const itemKey = row.type === 'item' ? getWorktreeHostIdentity(row.worktree) : null
    return (
      <div
        key={`project-frame:${vItem.key}`}
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-x-0 top-0',
          ctx.worktreeDragState.draggingWorktreeId !== null &&
            'transition-transform duration-150 ease-out will-change-transform'
        )}
        style={{
          height: vItem.size,
          transform: getWorktreeVirtualRowTransform(
            vItem.start,
            getItemPreviewOffset(ctx, vItem.index, itemKey)
          )
        }}
      >
        <ProjectFrameEdge piece={piece} gapInside />
      </div>
    )
  })
}
