import React, { useCallback, useMemo } from 'react'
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

function AgentMarkStatusRing({
  badge
}: {
  badge: Exclude<MarkBadgeKind, null>
}): React.JSX.Element {
  if (badge === 'working') {
    return (
      <AgentWorkingSpinner className="pointer-events-none absolute inset-0 size-full border-[1.5px] border-agent-working/25 border-t-agent-working" />
    )
  }
  return (
    <span
      aria-hidden="true"
      data-agent-mark-badge={badge}
      className={cn(
        'pointer-events-none absolute inset-0 rounded-full border-[1.5px]',
        badge === 'monitoring' && 'border-dashed border-agent-working/75 animate-pulse',
        badge === 'needs' && 'border-agent-working bg-agent-working/10',
        badge === 'failed' && 'border-destructive bg-destructive/10'
      )}
    />
  )
}

/** Single-pass top-3 summary key by urgency rank; identical displayed facts produce the same key. */
export function buildAgentMarkStackKey(
  rootRows: readonly DashboardAgentRow[],
  signalLines: readonly SlotAgentLine[] | undefined
): string {
  const totalCount = rootRows.length
  if (totalCount === 0) {
    return ''
  }

  let signalByPaneKey: Map<string, SlotLineSignal> | null = null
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
    let signal: SlotLineSignal | undefined
    if (signalLines?.length) {
      const aligned = signalLines[index]
      if (aligned && aligned.agent === row) {
        signal = aligned.signal
      } else {
        if (!signalByPaneKey) {
          signalByPaneKey = new Map<string, SlotLineSignal>()
          for (const line of signalLines) {
            signalByPaneKey.set(line.agent.paneKey, line.signal)
          }
        }
        signal = signalByPaneKey.get(row.paneKey)
      }
    }
    const badge = signalToMarkBadge(signal)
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

  return `${totalCount}\0${top.map(({ kind, badge }) => `${kind}\x01${badge ?? ''}`).join('\0')}`
}

function parseAgentMarkStackSummary(summaryKey: string): AgentMarkStackSummary {
  if (!summaryKey) {
    return EMPTY_MARK_STACK_SUMMARY
  }
  const [countPart, ...markParts] = summaryKey.split('\0')
  const marks: AgentMarkEntry[] = markParts.map((part) => {
    const [kind, badge] = part.split('\x01')
    return {
      kind: kind as DashboardAgentRow['agentType'],
      badge: (badge || null) as MarkBadgeKind
    }
  })
  return {
    marks,
    totalCount: Number(countPart),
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

  const summaryKey = useMemo(
    () => buildAgentMarkStackKey(rootRows, sharedSignals?.lines),
    [rootRows, sharedSignals]
  )
  const { marks, totalCount, tooltip } = useMemo(
    () => parseAgentMarkStackSummary(summaryKey),
    [summaryKey]
  )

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
      <span className="inline-flex items-center gap-0.5">
        {marks.map(({ kind, badge }) => (
          <span
            key={kind}
            className={cn(
              'relative inline-flex shrink-0 items-center justify-center',
              badge ? 'size-4' : 'size-3.5'
            )}
          >
            {badge ? <AgentMarkStatusRing badge={badge} /> : null}
            <AgentTypeIcon
              agentType={kind}
              size={badge ? 10 : 12}
              className={cn(
                'shrink-0 grayscale contrast-125',
                badge ? 'size-2.5' : 'size-3 opacity-85'
              )}
            />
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
