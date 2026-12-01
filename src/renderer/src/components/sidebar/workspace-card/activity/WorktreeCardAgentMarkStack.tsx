import React, { useCallback, useMemo } from 'react'
import { Activity, ChevronDown, MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { agentRowDisplayDotState } from '../../../../../../shared/agent-row-dot-state'
import { buildAgentRowLineageTree } from '@/components/dashboard/rows/agent-row-lineage-model'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { useWorktreeAgentExpansionState } from './worktree-card-agents-expansion-state'
import { useWorktreeCardAgentSignals } from '../surface/worktree-card-title-status'
import type { SlotAgentLine } from '../slots/worktree-card-slot-agent-signals'
import type { SlotLineSignal } from '../slots/worktree-card-slot-signal'
import {
  identityIndicatorHoverHandlers,
  type IdentityBadgeProps
} from '../identity/worktree-card-header-items'
import { summarizeAgents } from './worktree-card-agent-summary'

type MarkBadgeKind = 'needs' | 'failed' | 'working' | 'monitoring' | null

type AgentMarkEntry = {
  paneKey: string
  kind: DashboardAgentRow['agentType']
  badge: MarkBadgeKind
}

export type AgentMarkStackSummary = {
  marks: readonly AgentMarkEntry[]
  totalCount: number
  overflowBadge: MarkBadgeKind
}

const MAX_DISPLAYED_AGENTS = 4
const EMPTY_MARK_STACK_SUMMARY: AgentMarkStackSummary = {
  marks: [],
  totalCount: 0,
  overflowBadge: null
}

const MARK_BADGE_PRIORITY: Record<Exclude<MarkBadgeKind, null>, number> = {
  needs: 0,
  failed: 1,
  working: 2,
  monitoring: 3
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

function rowFallbackBadge(row: DashboardAgentRow): MarkBadgeKind {
  const dotState = agentRowDisplayDotState(row)
  if (dotState === 'waiting' || dotState === 'blocked' || dotState === 'permission') {
    return 'needs'
  }
  if (dotState === 'failed') {
    return 'failed'
  }
  if (dotState === 'working') {
    return 'working'
  }
  if (dotState === 'monitoring') {
    return 'monitoring'
  }
  return null
}

function lookupRowBadge(
  row: DashboardAgentRow,
  index: number | null,
  signalLines: readonly SlotAgentLine[] | undefined,
  getSignalByPaneKey: () => Map<string, SlotLineSignal>
): MarkBadgeKind {
  if (!signalLines?.length) {
    return rowFallbackBadge(row)
  }
  if (index !== null) {
    const aligned = signalLines[index]
    if (aligned && aligned.agent === row) {
      return signalToMarkBadge(aligned.signal)
    }
  }
  return signalToMarkBadge(getSignalByPaneKey().get(row.paneKey))
}

function resolveSubtreeBadge(
  root: DashboardAgentRow,
  index: number,
  signalLines: readonly SlotAgentLine[] | undefined,
  getSignalByPaneKey: () => Map<string, SlotLineSignal>,
  childrenByParentPaneKey: ReadonlyMap<string, readonly DashboardAgentRow[]> | undefined
): MarkBadgeKind {
  let badge = lookupRowBadge(root, index, signalLines, getSignalByPaneKey)
  const directChildren = childrenByParentPaneKey?.get(root.paneKey)
  if (!directChildren?.length) {
    return badge
  }
  const visited = new Set<string>([root.paneKey])
  const stack: DashboardAgentRow[] = [...directChildren]
  while (stack.length > 0) {
    const node = stack.pop()!
    if (visited.has(node.paneKey)) {
      continue
    }
    visited.add(node.paneKey)
    badge = moreUrgentBadge(badge, lookupRowBadge(node, null, signalLines, getSignalByPaneKey))
    if (badge === 'needs') {
      return badge
    }
    const children = childrenByParentPaneKey?.get(node.paneKey)
    if (children?.length) {
      for (const child of children) {
        stack.push(child)
      }
    }
  }
  return badge
}

/** Single-pass top-4 agent summary key in stable row order; rolls up subagent and overflow badges. */
export function buildAgentMarkStackKey(
  rootRows: readonly DashboardAgentRow[],
  signalLines: readonly SlotAgentLine[] | undefined,
  childrenByParentPaneKey?: ReadonlyMap<string, readonly DashboardAgentRow[]>
): string {
  const totalCount = rootRows.length
  if (totalCount === 0) {
    return ''
  }

  let signalByPaneKey: Map<string, SlotLineSignal> | null = null
  const getSignalByPaneKey = (): Map<string, SlotLineSignal> => {
    if (!signalByPaneKey) {
      signalByPaneKey = new Map<string, SlotLineSignal>()
      if (signalLines) {
        for (const line of signalLines) {
          signalByPaneKey.set(line.agent.paneKey, line.signal)
        }
      }
    }
    return signalByPaneKey
  }

  const displayCount = Math.min(totalCount, MAX_DISPLAYED_AGENTS)
  const parts: string[] = []
  for (let index = 0; index < displayCount; index++) {
    const row = rootRows[index]
    const badge = resolveSubtreeBadge(
      row,
      index,
      signalLines,
      getSignalByPaneKey,
      childrenByParentPaneKey
    )
    parts.push(`${row.paneKey}\x01${row.agentType}\x01${badge ?? ''}`)
  }

  let overflowBadge: MarkBadgeKind = null
  for (let index = displayCount; index < totalCount; index++) {
    overflowBadge = moreUrgentBadge(
      overflowBadge,
      resolveSubtreeBadge(
        rootRows[index],
        index,
        signalLines,
        getSignalByPaneKey,
        childrenByParentPaneKey
      )
    )
    if (overflowBadge === 'needs') {
      break
    }
  }

  return `${totalCount}\0${overflowBadge ?? ''}\0${parts.join('\0')}`
}

function parseMarkBadge(raw: string | undefined): MarkBadgeKind {
  if (raw === 'needs' || raw === 'failed' || raw === 'working' || raw === 'monitoring') {
    return raw
  }
  return null
}

function parseAgentMarkStackSummary(
  summaryKey: string,
  rootRows: readonly DashboardAgentRow[]
): AgentMarkStackSummary {
  if (!summaryKey) {
    return EMPTY_MARK_STACK_SUMMARY
  }
  const [countPart, overflowPart, ...markParts] = summaryKey.split('\0')
  const marks: AgentMarkEntry[] = []
  for (let index = 0; index < markParts.length; index += 1) {
    const [paneKey, , badge] = markParts[index].split('\x01')
    const row = rootRows[index]
    if (!row) {
      continue
    }
    marks.push({
      paneKey,
      kind: row.agentType,
      badge: parseMarkBadge(badge)
    })
  }
  return {
    marks,
    totalCount: Number(countPart),
    overflowBadge: parseMarkBadge(overflowPart)
  }
}

function MarkBadgeGlyph({ badge }: { badge: Exclude<MarkBadgeKind, null> }): React.JSX.Element {
  if (badge === 'monitoring') {
    return (
      <Activity
        aria-hidden="true"
        data-agent-mark-badge="monitoring"
        className="size-2.5 shrink-0 text-agent-working"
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
        badge === 'failed' && 'bg-destructive'
      )}
    />
  )
}

export const WorktreeCardAgentMarkStack = React.memo(function WorktreeCardAgentMarkStack({
  worktreeId,
  executionHostId,
  agents,
  card,
  hasHoverDetails = false
}: {
  worktreeId: string
  executionHostId?: ExecutionHostId
  agents: readonly DashboardAgentRow[]
  card?: IdentityBadgeProps['card']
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

  const summaryKey = useMemo(
    () => buildAgentMarkStackKey(rootRows, sharedSignals?.lines, childrenByParentPaneKey),
    [rootRows, sharedSignals, childrenByParentPaneKey]
  )
  const { marks, totalCount, overflowBadge } = useMemo(
    () => parseAgentMarkStackSummary(summaryKey, rootRows),
    [summaryKey, rootRows]
  )
  const accessibleSummary = useMemo(() => {
    if (rootRows.length === 0) {
      return ''
    }
    const agentTypes = [
      ...new Set(rootRows.map((row) => formatAgentTypeLabel(row.agentType)))
    ].join(', ')
    const statusSummary = summarizeAgents(agents, agentTypes, t)
    return statusSummary.startsWith(`${agentTypes}:`)
      ? statusSummary
      : t('sidebar.agentMarkStack.summary', '{{agents}} · {{status}}', {
          agents: agentTypes,
          status: statusSummary
        })
  }, [agents, rootRows, t])

  const hover = card ? identityIndicatorHoverHandlers({ card, hasHoverDetails }) : null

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
                'size-3 shrink-0 grayscale contrast-125 transition-[opacity,filter] group-hover/agent-stack:opacity-100 group-hover/agent-stack:grayscale-0 group-focus-visible/agent-stack:opacity-100 group-focus-visible/agent-stack:grayscale-0 motion-reduce:transition-none',
                badge === null && 'opacity-85',
                compactRootListExpanded && 'opacity-100 grayscale-0'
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
