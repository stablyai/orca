import React, { useCallback, useMemo } from 'react'
import { Activity, ChevronDown, CircleCheck, CircleSlash, MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { agentRowDisplayDotState } from '../../../../../../shared/agent-row-dot-state'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { buildAgentRowLineageTree } from '@/lib/agent-status/presentation/agent-row-lineage-model'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { AgentMarkIcon } from './AgentMarkIcon'
import { useWorktreeAgentExpansionState } from './worktree-card-agents-expansion-state'
import { useWorktreeCardAgentSignals } from '../surface/worktree-card-title-status'
import type { SlotAgentLine } from '../slots/worktree-card-slot-agent-signals'
import type { SlotLineSignal } from '../slots/worktree-card-slot-signal'
import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import { createIndicatorHoverHandlers } from '../identity/worktree-card-header-items'
import { summarizeAgentStates } from './worktree-card-agent-summary'
import { SUMMARY_STATE_ORDER } from '@/lib/agent-status/presentation/agent-summary-state-order'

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
  rootDotStates: readonly AgentDotState[]
}

const MAX_DISPLAYED_AGENTS = 4
const EMPTY_MARK_STACK_SUMMARY: AgentMarkStackSummary = {
  marks: [],
  totalCount: 0,
  overflowBadge: null,
  rootDotStates: []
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
  const { presentation, dotStateOverride } = resolveRowProgramStatus(row)
  const dotState = dotStateOverride ?? agentRowDisplayDotState(row)
  if (
    presentation.attention ||
    dotState === 'waiting' ||
    dotState === 'blocked' ||
    dotState === 'permission'
  ) {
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

const BADGE_MIN_DOT_STATE: Record<Exclude<MarkBadgeKind, null>, AgentDotState> = {
  needs: 'permission',
  failed: 'failed',
  working: 'working',
  monitoring: 'monitoring'
}

const DOT_STATE_RANK = new Map(SUMMARY_STATE_ORDER.map((state, index) => [state, index]))

function rowEffectiveDotState(row: DashboardAgentRow): AgentDotState {
  const { presentation, dotStateOverride } = resolveRowProgramStatus(row)
  const dotState = dotStateOverride ?? agentRowDisplayDotState(row)
  return presentation.attention ? promoteDotStateForBadge(dotState, 'needs') : dotState
}

function promoteDotStateForBadge(dotState: AgentDotState, badge: MarkBadgeKind): AgentDotState {
  if (!badge) {
    return dotState
  }
  const badgeState = BADGE_MIN_DOT_STATE[badge]
  return (DOT_STATE_RANK.get(dotState) ?? Infinity) <= (DOT_STATE_RANK.get(badgeState) ?? Infinity)
    ? dotState
    : badgeState
}

/** Single-pass top-4 agent summary in stable row order; rolls up subagent and overflow badges. */
export function buildAgentMarkStackSummary(
  rootRows: readonly DashboardAgentRow[],
  signalLines: readonly SlotAgentLine[] | undefined,
  childrenByParentPaneKey?: ReadonlyMap<string, readonly DashboardAgentRow[]>
): AgentMarkStackSummary {
  const totalCount = rootRows.length
  if (totalCount === 0) {
    return EMPTY_MARK_STACK_SUMMARY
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
  const marks: AgentMarkEntry[] = []
  const rootDotStates: AgentDotState[] = []
  let overflowBadge: MarkBadgeKind = null
  for (let index = 0; index < totalCount; index++) {
    const row = rootRows[index]
    const badge = resolveSubtreeBadge(
      row,
      index,
      signalLines,
      getSignalByPaneKey,
      childrenByParentPaneKey
    )
    if (index < displayCount) {
      marks.push({ paneKey: row.paneKey, kind: row.agentType, badge })
    } else {
      overflowBadge = moreUrgentBadge(overflowBadge, badge)
    }
    rootDotStates.push(promoteDotStateForBadge(rowEffectiveDotState(row), badge))
  }

  return { marks, totalCount, overflowBadge, rootDotStates }
}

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

// Cut a 5px circle from the 12px agent logo at the monitoring pulse's centre (12px,12px in the 14px mark) so row backgrounds show through.
const MONITORING_LOGO_CUTOUT_CLASS =
  'mask-[radial-gradient(circle_at_11px_11px,transparent_5px,#000_5.5px)]'

function MarkBadgeGlyph({ badge }: { badge: Exclude<MarkBadgeKind, null> }): React.JSX.Element {
  if (badge === 'monitoring') {
    return (
      <Activity
        aria-hidden="true"
        data-agent-mark-badge="monitoring"
        strokeWidth={3}
        className="pointer-events-none absolute top-[7.5px] left-[7.5px] size-[9px] text-agent-working-text"
      />
    )
  }
  return (
    <span
      aria-hidden="true"
      data-agent-mark-badge={badge}
      className={cn(
        'pointer-events-none absolute -right-0.5 -bottom-0.5 block size-1.5 rounded-full',
        badge === 'working' && 'bg-agent-working',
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
  closedCount = 0,
  doneCount = 0,
  onHoverOpenChange,
  hasHoverDetails = false
}: {
  worktreeId: string
  executionHostId?: ExecutionHostId
  agents: readonly DashboardAgentRow[]
  /** Closed chats listed behind this chip; never drawn as agent marks. */
  closedCount?: number
  /** Chats behind this chip that the user moved to Done. */
  doneCount?: number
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

  const { marks, totalCount, overflowBadge, rootDotStates } = useMemo(
    () => buildAgentMarkStackSummary(rootRows, sharedSignals?.lines, childrenByParentPaneKey),
    [rootRows, sharedSignals, childrenByParentPaneKey]
  )
  const accessibleSummary = useMemo(() => {
    if (rootRows.length === 0) {
      return ''
    }
    const agentTypes = [
      ...new Set(rootRows.map((row) => formatAgentTypeLabel(row.agentType)))
    ].join(', ')
    const statusSummary = summarizeAgentStates(rootDotStates, agentTypes, t)
    return hasMultipleDotStates(rootDotStates)
      ? statusSummary
      : t('sidebar.agentMarkStack.summary', '{{agents}} · {{status}}', {
          agents: agentTypes,
          status: statusSummary
        })
  }, [rootDotStates, rootRows, t])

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

  if (totalCount === 0 && closedCount === 0 && doneCount === 0) {
    return null
  }
  const closedLabel = closedCount
    ? t('components.sidebar.closedChats.count', '{{count}} closed', {
        count: closedCount,
        defaultValue_one: '{{count}} closed'
      })
    : ''
  const doneLabel = doneCount ? `${t('threads.done', 'Done')} ${doneCount}` : ''
  const label = [accessibleSummary, closedLabel, doneLabel].filter(Boolean).join(' · ')
  // Done chats are put away, so they stand for the workspace only once nothing else does.
  const RestingIcon = closedCount ? CircleSlash : CircleCheck

  return (
    <Button
      variant="sidebar-chip"
      size="chip-flush"
      type="button"
      draggable={false}
      data-worktree-agent-mark-stack=""
      data-worktree-card-identity-indicator=""
      aria-expanded={compactRootListExpanded}
      aria-label={label}
      title={label}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onPointerDown={handlePointerDown}
      onPointerEnter={hover?.onPointerEnter}
      onPointerLeave={hover?.onPointerLeave}
      onFocus={hover?.onFocus}
      onKeyDown={handleKeyDown}
      className="group/agent-stack"
    >
      {totalCount === 0 ? (
        <span className="inline-flex items-center gap-1 text-3xs text-muted-foreground tabular-nums">
          <RestingIcon aria-hidden="true" className="size-2.5 shrink-0" />
          {closedCount || doneCount}
        </span>
      ) : null}
      <span className="inline-flex items-center gap-0.5">
        {marks.map(({ paneKey, kind, badge }) => (
          <span
            key={paneKey}
            className="relative inline-flex size-3.5 shrink-0 items-center justify-center"
          >
            <AgentMarkIcon
              agentType={kind}
              active={badge !== null}
              className={cn(
                'transition-[opacity,filter] group-hover/agent-stack:opacity-100 group-hover/agent-stack:contrast-150 dark:group-hover/agent-stack:brightness-115 group-focus-visible/agent-stack:opacity-100 group-focus-visible/agent-stack:contrast-150 dark:group-focus-visible/agent-stack:brightness-115 motion-reduce:transition-none',
                compactRootListExpanded && 'opacity-100 contrast-150 dark:brightness-115',
                badge === 'monitoring' && MONITORING_LOGO_CUTOUT_CLASS
              )}
            />
            {badge ? <MarkBadgeGlyph badge={badge} /> : null}
          </span>
        ))}
      </span>
      {totalCount > marks.length ? (
        <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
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
            : cn(
                '-rotate-90',
                // With no marks, the count alone would not read as something that opens.
                totalCount > 0 &&
                  'hidden group-hover/agent-stack:block group-focus-visible/agent-stack:block'
              )
        )}
      />
    </Button>
  )
})
