import React, { useMemo } from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { cn } from '@/lib/class-names'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import type { RenderRow } from '../listing/render-row'
import { getIndentGuideOffset } from '../rows/indentation'
import {
  getActiveIndentGuideKeys,
  getIndentGuideAncestors,
  getIndentGuideSegments
} from './indent-guides'

/** Decorative vertical indent guides for open project-tree headers behind the virtualized rows. */
export const WorktreeSidebarIndentGuides = React.memo(function WorktreeSidebarIndentGuides({
  renderRows,
  groupBy,
  virtualItems,
  activeWorktreeId,
  activeWorkspaceExecutionHostId,
  hidden
}: {
  renderRows: readonly RenderRow[]
  groupBy: WorktreeGroupBy
  virtualItems: readonly VirtualItem[]
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  hidden: boolean
}): React.JSX.Element | null {
  const ancestors = useMemo(
    () => getIndentGuideAncestors(renderRows, groupBy),
    [renderRows, groupBy]
  )
  const activeAncestors = useMemo(
    () =>
      getActiveIndentGuideKeys(
        renderRows,
        ancestors,
        activeWorktreeId,
        activeWorkspaceExecutionHostId
      ),
    [renderRows, ancestors, activeWorktreeId, activeWorkspaceExecutionHostId]
  )
  // Why: rows slide by preview offsets mid-drag; static guides would cut across them.
  if (hidden || ancestors.length === 0) {
    return null
  }
  const segments = getIndentGuideSegments(ancestors, virtualItems, activeAncestors)
  if (segments.length === 0) {
    return null
  }
  return (
    <div
      aria-hidden="true"
      data-worktree-indent-guides=""
      className="pointer-events-none absolute inset-0"
    >
      {segments.map((segment) => (
        <div
          key={`${segment.key}:${segment.level}:${segment.top}`}
          data-worktree-indent-guide={segment.active ? 'active' : 'inactive'}
          className={cn(
            'absolute w-px',
            segment.active
              ? 'bg-worktree-sidebar-foreground/45'
              : 'bg-worktree-sidebar-foreground/15'
          )}
          style={{
            left: getIndentGuideOffset(segment.level),
            top: segment.top,
            height: segment.bottom - segment.top
          }}
        />
      ))}
    </div>
  )
})
