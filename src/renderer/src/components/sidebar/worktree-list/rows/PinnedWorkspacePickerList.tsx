import React, { useMemo } from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { cn } from '@/lib/class-names'
import { isActiveSidebarWorkspace } from '../../../../../../shared/sidebar-list/selection/active-workspace'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  useHostScopedWorktreeActivityStatuses,
  worktreeActivityKey
} from '../../workspace-card/activity/use-worktree-activity-statuses'
import { WorktreeParentPickerRow } from '../../workspace-actions/parenting/WorktreeParentPickerRow'
import type { PinnedWorkspaceCandidate } from './pinned-workspace-picker-model'

export function PinnedWorkspacePickerList({
  filtered,
  virtualItems,
  totalSize,
  activeIndex,
  optionIdPrefix,
  activeWorktreeId,
  activeWorkspaceExecutionHostId,
  onHighlight,
  onSelect
}: {
  filtered: readonly PinnedWorkspaceCandidate[]
  virtualItems: readonly VirtualItem[]
  totalSize: number
  activeIndex: number
  optionIdPrefix: string
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  onHighlight: (index: number) => void
  onSelect: (candidate: PinnedWorkspaceCandidate) => void
}): React.JSX.Element {
  const visibleWorktreeRefs = useMemo(
    () =>
      virtualItems.flatMap((row) => {
        const candidate = filtered[row.index]
        return candidate ? [{ id: candidate.worktree.id, hostId: candidate.executionHostId }] : []
      }),
    [filtered, virtualItems]
  )
  const statuses = useHostScopedWorktreeActivityStatuses(visibleWorktreeRefs)

  return (
    <div className="relative w-full" style={{ height: totalSize }}>
      {virtualItems.map((virtualRow) => {
        const candidate = filtered[virtualRow.index]
        if (!candidate) {
          return null
        }
        const isHighlighted = virtualRow.index === activeIndex
        return (
          <div
            key={candidate.key}
            id={`${optionIdPrefix}-${virtualRow.index}`}
            role="option"
            aria-selected={isHighlighted}
            data-selected={isHighlighted || undefined}
            className={cn(
              'absolute left-0 top-0 flex w-full cursor-default select-none items-start gap-2 overflow-hidden rounded-sm px-2 py-2 text-sm outline-none',
              isHighlighted && 'bg-accent text-accent-foreground'
            )}
            style={{
              height: virtualRow.size,
              transform: `translateY(${virtualRow.start}px)`
            }}
            onPointerMove={() => onHighlight(virtualRow.index)}
            onClick={() => onSelect(candidate)}
          >
            <WorktreeParentPickerRow
              candidate={candidate.worktree}
              repo={candidate.repo}
              status={
                statuses.get(
                  worktreeActivityKey({
                    id: candidate.worktree.id,
                    hostId: candidate.executionHostId
                  })
                ) ?? 'inactive'
              }
              isCurrent={isActiveSidebarWorkspace(
                { ...candidate.worktree, hostId: candidate.executionHostId },
                {
                  worktreeId: activeWorktreeId,
                  hostId: activeWorkspaceExecutionHostId
                }
              )}
              machineHostId={
                candidate.executionHostId === 'local' ? undefined : candidate.executionHostId
              }
            />
          </div>
        )
      })}
    </div>
  )
}
