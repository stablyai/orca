import React, { useCallback, useMemo, useRef } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { buildAgentRowLineageTree } from '@/components/dashboard/rows/agent-row-lineage-model'
import { getAgentUrgencyRank } from './worktree-card-agent-summary'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { useWorktreeAgentExpansionState } from './worktree-card-agents-expansion-state'
import { useWorktreeCardAgentSignals } from '../surface/worktree-card-title-status'
import type { SlotAgentLine } from '../slots/worktree-card-slot-agent-signals'
import type { SlotLineSignal } from '../slots/worktree-card-slot-signal'

type MarkBadgeKind = 'needs' | 'failed' | 'working' | 'monitoring' | null

type AgentMarkEntry = {
  kind: DashboardAgentRow['agentType']
  badge: MarkBadgeKind
}

export type AgentMarkStackSummary = {
  marks: readonly AgentMarkEntry[]
  totalCount: number
  tooltip: string
}

const MAX_DISPLAYED_KINDS = 3
const EMPTY_MARK_STACK_SUMMARY: AgentMarkStackSummary = {
  marks: [],
  totalCount: 0,
  tooltip: ''
}

const MARK_BADGE_PRIORITY: Record<Exclude<MarkBadgeKind, null>, number> = {
  needs: 0,
  failed: 1,
  working: 2,
  monitoring: 3
}

function signalToMarkBadge(signal: SlotLineSignal | undefined): MarkBadgeKind {
  if (!signal) {
    return null
  }
  if (signal.kind === 'needs') {
    return 'needs'
  }
  if (signal.kind === 'failed') {
    return 'failed'
  }
  if (signal.kind === 'working') {
    return signal.monitoring ? 'monitoring' : 'working'
  }
  return null
}

function moreUrgentBadge(a: MarkBadgeKind, b: MarkBadgeKind): MarkBadgeKind {
  if (!a) {
    return b
  }
  if (!b) {
    return a
  }
  return MARK_BADGE_PRIORITY[a] <= MARK_BADGE_PRIORITY[b] ? a : b
}

function AgentMarkCornerBadge({
  badge
}: {
  badge: Exclude<MarkBadgeKind, null>
}): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      data-agent-mark-badge={badge}
      className="pointer-events-none absolute -right-0.5 -bottom-0.5 inline-flex size-2 items-center justify-center rounded-full bg-worktree-sidebar"
    >
      {badge === 'working' ? (
        <AgentWorkingSpinner className="size-1.5 border-[1.25px]" />
      ) : (
        <span
          className={cn(
            'block size-1.5 rounded-full',
            badge === 'monitoring' && 'bg-agent-working animate-pulse',
            badge === 'needs' && 'bg-agent-working',
            badge === 'failed' && 'bg-destructive'
          )}
        />
      )}
    </span>
  )
}

function lookupRowSignal(
  row: DashboardAgentRow,
  index: number,
  signalLines: readonly SlotAgentLine[] | undefined,
  signalByPaneKeyRef: { current: Map<string, SlotLineSignal> | null }
): SlotLineSignal | undefined {
  if (!signalLines?.length) {
    return undefined
  }
  const aligned = signalLines[index]
  if (aligned && aligned.agent === row) {
    return aligned.signal
  }
  let map = signalByPaneKeyRef.current
  if (!map) {
    map = new Map<string, SlotLineSignal>()
    for (const line of signalLines) {
      map.set(line.agent.paneKey, line.signal)
    }
    signalByPaneKeyRef.current = map
  }
  return map.get(row.paneKey)
}

/** Single-pass top-3 summary by urgency rank; reuses `previous` when displayed facts are unchanged. */
export function summarizeAgentMarkStack(
  rootRows: readonly DashboardAgentRow[],
  signalLines: readonly SlotAgentLine[] | undefined,
  previous?: AgentMarkStackSummary
): AgentMarkStackSummary {
  const totalCount = rootRows.length
  if (totalCount === 0) {
    return EMPTY_MARK_STACK_SUMMARY
  }

  const signalByPaneKeyRef: { current: Map<string, SlotLineSignal> | null } = { current: null }
  const byKind = new Map<
    DashboardAgentRow['agentType'],
    {
      kind: DashboardAgentRow['agentType']
      bestRank: number
      firstAtBestRank: number
      badge: MarkBadgeKind
    }
  >()

  for (let index = 0; index < totalCount; index++) {
    const row = rootRows[index]
    const rank = getAgentUrgencyRank(row)
    const badge = signalToMarkBadge(lookupRowSignal(row, index, signalLines, signalByPaneKeyRef))
    const existing = byKind.get(row.agentType)
    if (!existing) {
      byKind.set(row.agentType, {
        kind: row.agentType,
        bestRank: rank,
        firstAtBestRank: index,
        badge
      })
    } else {
      if (rank < existing.bestRank) {
        existing.bestRank = rank
        existing.firstAtBestRank = index
      }
      existing.badge = moreUrgentBadge(existing.badge, badge)
    }
  }

  const top: {
    kind: DashboardAgentRow['agentType']
    bestRank: number
    firstAtBestRank: number
    badge: MarkBadgeKind
  }[] = []
  for (const entry of byKind.values()) {
    let insertAt = top.length
    while (insertAt > 0) {
      const prev = top[insertAt - 1]
      if (
        entry.bestRank < prev.bestRank ||
        (entry.bestRank === prev.bestRank && entry.firstAtBestRank < prev.firstAtBestRank)
      ) {
        insertAt--
      } else {
        break
      }
    }
    if (insertAt < MAX_DISPLAYED_KINDS) {
      top.splice(insertAt, 0, entry)
      if (top.length > MAX_DISPLAYED_KINDS) {
        top.pop()
      }
    }
  }

  if (
    previous &&
    previous.totalCount === totalCount &&
    previous.marks.length === top.length &&
    top.every(
      (entry, index) =>
        previous.marks[index].kind === entry.kind && previous.marks[index].badge === entry.badge
    )
  ) {
    return previous
  }

  const marks: AgentMarkEntry[] = top.map(({ kind, badge }) => ({ kind, badge }))
  return {
    marks,
    totalCount,
    tooltip: marks.map(({ kind }) => formatAgentTypeLabel(kind)).join(', ')
  }
}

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
  const sharedSignals = useWorktreeCardAgentSignals(agents)
  const rootRows = useMemo(
    () => sharedSignals?.rootRows ?? buildAgentRowLineageTree(agents).rootRows,
    [sharedSignals, agents]
  )
  const cachedSummaryRef = useRef<AgentMarkStackSummary>(EMPTY_MARK_STACK_SUMMARY)

  const { marks, totalCount, tooltip } = useMemo(() => {
    const next = summarizeAgentMarkStack(rootRows, sharedSignals?.lines, cachedSummaryRef.current)
    cachedSummaryRef.current = next
    return next
  }, [rootRows, sharedSignals])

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
      variant="sidebar-chip"
      size="chip-padded"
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
      className="group/agent-stack first:-ml-1.5"
    >
      <span className="inline-flex items-center gap-1">
        {marks.map(({ kind, badge }) => (
          <span
            key={kind}
            className="relative inline-flex size-3.5 shrink-0 items-center justify-center"
          >
            <AgentTypeIcon
              agentType={kind}
              size={12}
              className={cn('size-3 shrink-0', badge === null && 'opacity-65')}
            />
            {badge ? <AgentMarkCornerBadge badge={badge} /> : null}
          </span>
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
          'size-2.5 shrink-0 text-muted-foreground transition-[opacity,transform] motion-reduce:transition-none',
          compactRootListExpanded
            ? 'opacity-100'
            : 'opacity-0 -rotate-90 group-hover/agent-stack:opacity-100 group-focus-visible/agent-stack:opacity-100'
        )}
      />
    </Button>
  )
})
