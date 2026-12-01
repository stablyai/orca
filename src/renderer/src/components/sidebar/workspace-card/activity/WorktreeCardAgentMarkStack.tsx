import React, { useCallback, useMemo } from 'react'
import { Activity, ChevronDown, MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { buildAgentRowLineageTree } from '@/components/dashboard/rows/agent-row-lineage-model'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { useWorktreeAgentExpansionState } from './worktree-card-agents-expansion-state'
import { useWorktreeCardAgentSignals } from '../surface/worktree-card-title-status'
import type { SlotAgentLine } from '../slots/worktree-card-slot-agent-signals'
import type { SlotLineSignal } from '../slots/worktree-card-slot-signal'

type MarkBadgeKind = 'needs' | 'failed' | 'working' | 'monitoring' | null

type AgentMarkEntry = {
  paneKey: string
  kind: DashboardAgentRow['agentType']
  badge: MarkBadgeKind
}

export type AgentMarkStackSummary = {
  marks: readonly AgentMarkEntry[]
  totalCount: number
  tooltip: string
}

const MAX_DISPLAYED_AGENTS = 4
const EMPTY_MARK_STACK_SUMMARY: AgentMarkStackSummary = {
  marks: [],
  totalCount: 0,
  tooltip: ''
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

/** Single-pass top-4 agent summary key in stable row order; identical displayed facts produce the same key. */
export function buildAgentMarkStackKey(
  rootRows: readonly DashboardAgentRow[],
  signalLines: readonly SlotAgentLine[] | undefined
): string {
  const totalCount = rootRows.length
  if (totalCount === 0) {
    return ''
  }

  let signalByPaneKey: Map<string, SlotLineSignal> | null = null
  const displayCount = Math.min(totalCount, MAX_DISPLAYED_AGENTS)
  const parts: string[] = []

  for (let index = 0; index < displayCount; index++) {
    const row = rootRows[index]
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
    parts.push(`${row.paneKey}\x01${row.agentType}\x01${badge ?? ''}`)
  }

  return `${totalCount}\0${parts.join('\0')}`
}

function parseAgentMarkStackSummary(summaryKey: string): AgentMarkStackSummary {
  if (!summaryKey) {
    return EMPTY_MARK_STACK_SUMMARY
  }
  const [countPart, ...markParts] = summaryKey.split('\0')
  const marks: AgentMarkEntry[] = markParts.map((part) => {
    const [paneKey, kind, badge] = part.split('\x01')
    return {
      paneKey,
      kind: kind as DashboardAgentRow['agentType'],
      badge: (badge || null) as MarkBadgeKind
    }
  })
  return {
    marks,
    totalCount: Number(countPart),
    tooltip: [...new Set(marks.map(({ kind }) => formatAgentTypeLabel(kind)))].join(', ')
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
                'size-3 shrink-0 grayscale contrast-125',
                badge === null && 'opacity-85'
              )}
            />
            {badge === 'monitoring' ? (
              <Activity
                aria-hidden="true"
                data-agent-mark-badge="monitoring"
                className="size-2.5 shrink-0 text-agent-working"
              />
            ) : badge ? (
              <span
                aria-hidden="true"
                data-agent-mark-badge={badge}
                className={cn(
                  'pointer-events-none absolute -right-0.5 -bottom-0.5 block size-1.5 rounded-full',
                  badge === 'working' && 'bg-agent-working animate-pulse',
                  badge === 'needs' && 'bg-agent-question',
                  badge === 'failed' && 'bg-destructive'
                )}
              />
            ) : null}
          </span>
        ))}
      </span>
      {totalCount > marks.length ? (
        <MoreHorizontal aria-hidden="true" className="size-2.5 shrink-0 text-muted-foreground" />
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
