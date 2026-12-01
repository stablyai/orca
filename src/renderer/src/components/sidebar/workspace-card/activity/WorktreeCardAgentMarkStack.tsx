import React, { useCallback, useMemo } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { buildAgentRowLineageTree } from '@/components/dashboard/rows/agent-row-lineage-model'
import { compareAgentUrgency } from './worktree-card-agent-summary'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { useWorktreeAgentExpansionState } from './worktree-card-agents-expansion-state'

export const WorktreeCardAgentMarkStack = React.memo(function WorktreeCardAgentMarkStack({
  worktreeId,
  executionHostId,
  agents
}: {
  worktreeId: string
  executionHostId?: ExecutionHostId
  agents: readonly DashboardAgentRow[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const { compactRootListExpanded, toggleCompactRootList } = useWorktreeAgentExpansionState(
    worktreeId,
    executionHostId
  )

  const { kinds, totalCount, tooltip } = useMemo(() => {
    const source = buildAgentRowLineageTree(agents).rootRows
    const sorted = [...source].sort(compareAgentUrgency)
    const kinds = [...new Set(sorted.map((row) => row.agentType))].slice(0, 3)
    return {
      kinds,
      totalCount: source.length,
      tooltip: kinds.map((kind) => formatAgentTypeLabel(kind)).join(', ')
    }
  }, [agents])

  const handleClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault()
      event.stopPropagation()
      toggleCompactRootList()
    },
    [toggleCompactRootList]
  )

  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    event.stopPropagation()
  }, [])

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.stopPropagation()
    }
  }, [])

  if (totalCount === 0) {
    return null
  }

  return (
    <Button
      variant="ghost-inset"
      size="chip"
      type="button"
      draggable={false}
      data-worktree-agent-mark-stack=""
      aria-expanded={compactRootListExpanded}
      aria-label={t('sidebar.agentMarkStack.toggle', '{{agents}} ({{count}})', {
        agents: tooltip,
        count: totalCount
      })}
      title={tooltip}
      onClick={handleClick}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      className={cn(
        'group/agent-stack -ml-1 inline-flex h-4 shrink-0 items-center gap-1 rounded-full px-1 text-muted-foreground transition-colors',
        'hover:bg-worktree-sidebar-accent dark:hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-foreground',
        'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring',
        compactRootListExpanded && 'bg-worktree-sidebar-accent/70 text-worktree-sidebar-foreground'
      )}
    >
      <span className="inline-flex items-center gap-0.5 opacity-80">
        {kinds.map((kind) => (
          <AgentTypeIcon key={kind} agentType={kind} size={12} className="size-3 shrink-0" />
        ))}
      </span>
      {totalCount > 1 ? (
        <span className="text-3xs font-medium leading-none tabular-nums text-muted-foreground">
          {totalCount}
        </span>
      ) : null}
      <ChevronDown
        aria-hidden="true"
        className={cn(
          'size-2.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
          compactRootListExpanded
            ? 'block'
            : 'hidden -rotate-90 group-hover/agent-stack:block group-focus-visible/agent-stack:block'
        )}
      />
    </Button>
  )
})
