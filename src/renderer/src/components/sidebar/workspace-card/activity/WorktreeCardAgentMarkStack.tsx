import React, { useCallback, useMemo } from 'react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { agentRowDisplayDotState } from '../../../../../../shared/agent-row-dot-state'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { useWorktreeAgentExpansionState } from './worktree-card-agents-expansion-state'

export const MAX_NEW_STYLE_ROOT_AGENTS = 4

export function sortRootKeysByUrgency(
  keys: readonly string[],
  getRow: (key: string) => DashboardAgentRow | null | undefined
): readonly string[] {
  if (keys.length <= MAX_NEW_STYLE_ROOT_AGENTS) {
    return keys
  }
  return [...keys].sort((a, b) => {
    const ra = getRow(a)
    const rb = getRow(b)
    return (ra ? agentUrgencyRank(ra) : 3) - (rb ? agentUrgencyRank(rb) : 3)
  })
}

export function agentUrgencyRank(row: DashboardAgentRow): number {
  const dot = agentRowDisplayDotState(row)
  if (dot === 'blocked') {
    return 0
  }
  if (dot === 'failed') {
    return 1
  }
  if (dot === 'working' || dot === 'monitoring') {
    return 2
  }
  return 3
}

/** Line-2 left agent brand mark stack: up to 3 distinct providers + count; click toggles inline agent rows. */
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
    const roots = agents.filter((row) => row.rowSource !== 'subagent')
    const source = roots.length > 0 ? roots : agents
    if (source.length === 0) {
      const emptyKinds: DashboardAgentRow['agentType'][] = []
      return { kinds: emptyKinds, totalCount: 0, tooltip: '' }
    }
    const sorted = [...source].sort((a, b) => agentUrgencyRank(a) - agentUrgencyRank(b))
    const uniqueKinds: DashboardAgentRow['agentType'][] = []
    for (const row of sorted) {
      if (!uniqueKinds.includes(row.agentType)) {
        uniqueKinds.push(row.agentType)
        if (uniqueKinds.length === 3) {
          break
        }
      }
    }
    const names = uniqueKinds.map((kind) => formatAgentTypeLabel(kind)).join(', ')
    return {
      kinds: uniqueKinds,
      totalCount: source.length,
      tooltip: names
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
    <button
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
        '-ml-1 inline-flex h-4 shrink-0 items-center gap-1 rounded-full px-1 text-muted-foreground transition-colors',
        'hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-foreground',
        'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring',
        compactRootListExpanded && 'bg-worktree-sidebar-accent/70 text-worktree-sidebar-foreground'
      )}
    >
      <span className="inline-flex items-center gap-0.5 opacity-80">
        {kinds.map((kind) => (
          <AgentTypeIcon key={kind} agentType={kind} size={12} className="shrink-0" />
        ))}
      </span>
      {totalCount > 1 ? (
        <span className="text-3xs font-medium leading-none tabular-nums text-muted-foreground">
          {totalCount}
        </span>
      ) : null}
    </button>
  )
})

/** Quiet toggle below capped agent sub-rows ("+N more agents" / "Show fewer"). */
export function WorktreeCardAgentsOverflowButton({
  hiddenCount,
  onToggle
}: {
  hiddenCount: number
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      type="button"
      data-worktree-agents-overflow={hiddenCount > 0 ? 'more' : 'less'}
      onClick={onToggle}
      className="flex h-5 items-center rounded px-1.5 text-left text-3xs text-muted-foreground/80 transition-colors hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring"
    >
      {hiddenCount > 0
        ? t('sidebar.agentMarkStack.moreAgents', '+{{count}} more agents', {
            count: hiddenCount,
            defaultValue_one: '+{{count}} more agent'
          })
        : t('sidebar.agentMarkStack.showFewer', 'Show fewer')}
    </button>
  )
}
