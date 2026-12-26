import React, { useCallback } from 'react'
import { ChevronDown } from 'lucide-react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

type IdleChildAgentGroupRowProps = {
  count: number
  expanded: boolean
  onToggle: () => void
  // Full-mode child rows use a wider inset; match it so the dots share one column.
  layout: 'compact' | 'full'
  // Sits among treeitem siblings, so it joins the tree at their level.
  ariaLevel: number
}

export function IdleChildAgentGroupRow({
  count,
  expanded,
  onToggle,
  layout,
  ariaLevel
}: IdleChildAgentGroupRowProps): React.JSX.Element {
  const t = useTranslate()
  const label = t('sidebar.agentSummary.idleChildCount', '{{count}} idle', { count })
  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault()
      e.stopPropagation()
      onToggle()
    },
    [onToggle]
  )
  const stopPropagation = useCallback((e: React.SyntheticEvent) => {
    e.stopPropagation()
  }, [])
  const stopActivationKey = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.stopPropagation()
    }
  }, [])
  return (
    <button
      type="button"
      draggable={false}
      className={cn(
        'worktree-agent-row-hover',
        'flex h-6 min-w-0 items-center gap-1 rounded-sm text-left text-[11px] leading-none',
        layout === 'full' ? '-ml-1 w-[calc(100%+0.25rem)] pl-1 pr-2' : 'w-full px-1',
        // Group header is meta, not an agent: use the trail tone so it doesn't read as a row name.
        'text-muted-foreground/65 tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring'
      )}
      data-idle-child-agent-group=""
      role="treeitem"
      aria-level={ariaLevel}
      aria-expanded={expanded}
      aria-label={
        expanded
          ? t('sidebar.agentSummary.hideIdleChildren', 'Hide {{count}} idle child agents', {
              count
            })
          : t('sidebar.agentSummary.showIdleChildren', 'Show {{count}} idle child agents', {
              count
            })
      }
      onClick={handleClick}
      onKeyDown={stopActivationKey}
      onMouseDown={stopPropagation}
      onPointerDown={stopPropagation}
      onDragStart={stopPropagation}
    >
      <span className="inline-flex shrink-0 opacity-60">
        <AgentStateDot state="idle" size="sm" title={null} />
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <ChevronDown
        className={cn(
          'size-3 shrink-0 text-muted-foreground/60 transition-transform duration-150',
          !expanded && '-rotate-90'
        )}
        aria-hidden
      />
    </button>
  )
}
