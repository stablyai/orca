import React, { useCallback, useMemo } from 'react'
import { useAgentPresentation } from './useWorktreeAgentRows'
import { Activity, ChevronDown, MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { buildAgentRowLineageTree } from '@/components/dashboard/rows/agent-row-lineage-model'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { useWorktreeAgentExpansionState } from './worktree-card-agents-expansion-state'
import { useWorktreeCardAgentSignals } from '../surface/worktree-card-title-status'
import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import { createIndicatorHoverHandlers } from '../identity/worktree-card-header-items'
import { summarizeAgentStates } from './worktree-card-agent-summary'
import {
  buildAgentMarkStackSummary,
  type MarkBadgeKind
} from './worktree-card-agent-mark-stack-summary'

function hasMultipleDotStates(dotStates: readonly AgentDotState[]): boolean {
  if (dotStates.length <= 1) {
    return false
  }
  const first = dotStates[0]
  for (let index = 1; index < dotStates.length; index += 1) {
    if (dotStates[index] !== first) {
      return true
    }
  }
  return false
}

function MarkBadgeGlyph({ badge }: { badge: Exclude<MarkBadgeKind, null> }): React.JSX.Element {
  if (badge === 'monitoring') {
    return (
      <Activity
        aria-hidden="true"
        data-agent-mark-badge="monitoring"
        strokeWidth={2.4}
        className="size-3 shrink-0 text-agent-working-text"
      />
    )
  }
  return (
    <span
      ref={badge === 'working' ? observeOffscreenAnimation : undefined}
      aria-hidden="true"
      data-agent-mark-badge={badge}
      className={cn(
        'pointer-events-none absolute -right-0.5 -bottom-0.5 block size-1.5 rounded-full',
        badge === 'working' && 'bg-agent-working animate-pulse',
        badge === 'needs' && 'bg-agent-question',
        badge === 'failed' && 'bg-destructive',
        badge === 'unread' && 'bg-muted-foreground'
      )}
    />
  )
}

export const WorktreeCardAgentMarkStack = React.memo(function WorktreeCardAgentMarkStack({
  worktreeId,
  executionHostId,
  agents,
  onHoverOpenChange,
  hasHoverDetails = false
}: {
  worktreeId: string
  executionHostId?: ExecutionHostId
  agents: readonly DashboardAgentRow[]
  onHoverOpenChange?: (open: boolean) => void
  hasHoverDetails?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const { compactRootListExpanded, toggleCompactRootList } = useWorktreeAgentExpansionState(
    worktreeId,
    executionHostId
  )
  const sharedSignals = useWorktreeCardAgentSignals(agents)
  const fallbackTree = useMemo(
    () => (sharedSignals ? null : buildAgentRowLineageTree(agents)),
    [sharedSignals, agents]
  )
  const rootRows = sharedSignals?.rootRows ?? fallbackTree!.rootRows
  const childrenByParentPaneKey =
    sharedSignals?.childrenByParentPaneKey ?? fallbackTree!.childrenByParentPaneKey

  const unreadChats = useAgentPresentation('unread-chats', (p) => p.unreadChats())
  const { marks, totalCount, unreadCount, overflowBadge, rootDotStates } = useMemo(
    () =>
      buildAgentMarkStackSummary(
        rootRows,
        sharedSignals?.lines,
        childrenByParentPaneKey,
        unreadChats
      ),
    [rootRows, sharedSignals, childrenByParentPaneKey, unreadChats]
  )
  const accessibleSummary = useMemo(() => {
    if (rootRows.length === 0) {
      return ''
    }
    const agentTypes = [
      ...new Set(rootRows.map((row) => formatAgentTypeLabel(row.agentType)))
    ].join(', ')
    const statusSummary = summarizeAgentStates(rootDotStates, agentTypes, t)
    const summary = hasMultipleDotStates(rootDotStates)
      ? statusSummary
      : t('sidebar.agentMarkStack.summary', '{{agents}} · {{status}}', {
          agents: agentTypes,
          status: statusSummary
        })
    return unreadCount
      ? [
          summary,
          t('auto.components.activity.ActivityTitlebarControls.unreadCount', '{{count}} unread', {
            count: unreadCount,
            defaultValue_one: '{{count}} unread'
          })
        ].join(', ')
      : summary
  }, [rootDotStates, rootRows, t, unreadCount])

  const hover = useMemo(
    () =>
      onHoverOpenChange ? createIndicatorHoverHandlers(onHoverOpenChange, hasHoverDetails) : null,
    [onHoverOpenChange, hasHoverDetails]
  )

  const handleClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault()
      event.stopPropagation()
      toggleCompactRootList()
    },
    [toggleCompactRootList]
  )

  const handleDoubleClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
  }, [])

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
      variant="sidebar-chip"
      size="chip-flush"
      type="button"
      draggable={false}
      data-worktree-agent-mark-stack=""
      data-worktree-card-identity-indicator=""
      aria-expanded={compactRootListExpanded}
      aria-label={accessibleSummary}
      title={accessibleSummary}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onPointerDown={handlePointerDown}
      onPointerEnter={hover?.onPointerEnter}
      onPointerLeave={hover?.onPointerLeave}
      onFocus={hover?.onFocus}
      onKeyDown={handleKeyDown}
      className="group/agent-stack"
    >
      <span className="inline-flex items-center gap-0.5">
        {marks.map(({ paneKey, kind, badge }) => (
          <span
            key={paneKey}
            className={cn(
              'relative inline-flex shrink-0 items-center justify-center',
              badge === 'monitoring' ? 'gap-0.5' : 'size-3.5'
            )}
          >
            <AgentTypeIcon
              agentType={kind}
              size={12}
              className={cn(
                'size-3 shrink-0 grayscale contrast-125 transition-[opacity,filter] group-hover/agent-stack:opacity-100 group-hover/agent-stack:contrast-150 dark:group-hover/agent-stack:brightness-115 group-focus-visible/agent-stack:opacity-100 group-focus-visible/agent-stack:contrast-150 dark:group-focus-visible/agent-stack:brightness-115 motion-reduce:transition-none',
                badge === null ? 'opacity-75' : 'opacity-90',
                compactRootListExpanded && 'opacity-100 contrast-150 dark:brightness-115'
              )}
            />
            {badge ? <MarkBadgeGlyph badge={badge} /> : null}
          </span>
        ))}
      </span>
      {totalCount > marks.length ? (
        <span
          className={cn(
            'relative inline-flex shrink-0 items-center justify-center',
            overflowBadge === 'monitoring' ? 'gap-0.5' : 'size-3.5'
          )}
        >
          <MoreHorizontal aria-hidden="true" className="size-2.5 shrink-0 text-muted-foreground" />
          {overflowBadge ? <MarkBadgeGlyph badge={overflowBadge} /> : null}
        </span>
      ) : null}
      <ChevronDown
        aria-hidden="true"
        className={cn(
          'size-2.5 shrink-0 text-muted-foreground transition-[opacity,transform] motion-reduce:transition-none',
          compactRootListExpanded
            ? 'opacity-100'
            : 'opacity-0 -rotate-90 group-hover/agent-stack:opacity-100 group-focus-visible/agent-stack:opacity-100'
        )}
      />
    </Button>
  )
})
