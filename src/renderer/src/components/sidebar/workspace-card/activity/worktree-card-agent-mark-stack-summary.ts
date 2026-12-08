import { agentRowDisplayDotState } from '../../../../../../shared/agent-row-dot-state'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import type { SlotAgentLine } from '../slots/worktree-card-slot-agent-signals'
import type { SlotLineSignal } from '../slots/worktree-card-slot-signal'
import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import { SUMMARY_STATE_ORDER } from './worktree-card-agent-summary'

export type MarkBadgeKind = 'needs' | 'failed' | 'working' | 'monitoring' | 'unread' | null

type AgentMarkEntry = {
  paneKey: string
  kind: DashboardAgentRow['agentType']
  badge: MarkBadgeKind
}

export type AgentMarkStackSummary = {
  marks: readonly AgentMarkEntry[]
  totalCount: number
  unreadCount: number
  overflowBadge: MarkBadgeKind
  rootDotStates: readonly AgentDotState[]
}

const MAX_DISPLAYED_AGENTS = 4
const EMPTY_MARK_STACK_SUMMARY: AgentMarkStackSummary = {
  marks: [],
  totalCount: 0,
  unreadCount: 0,
  overflowBadge: null,
  rootDotStates: []
}

const MARK_BADGE_PRIORITY: Record<Exclude<MarkBadgeKind, null>, number> = {
  needs: 0,
  failed: 1,
  working: 2,
  monitoring: 3,
  unread: 4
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
  childrenByParentPaneKey: ReadonlyMap<string, readonly DashboardAgentRow[]> | undefined,
  visitUnread: (paneKey: string) => MarkBadgeKind
): MarkBadgeKind {
  const rootUnread = visitUnread(root.paneKey)
  let badge = lookupRowBadge(root, index, signalLines, getSignalByPaneKey) ?? rootUnread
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
    const unread = visitUnread(node.paneKey)
    if (badge !== 'needs') {
      const nodeBadge = lookupRowBadge(node, null, signalLines, getSignalByPaneKey) ?? unread
      badge = moreUrgentBadge(badge, nodeBadge)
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
  monitoring: 'monitoring',
  unread: 'done'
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
  childrenByParentPaneKey?: ReadonlyMap<string, readonly DashboardAgentRow[]>,
  unreadChats?: ReadonlyMap<string, string>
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
  const unreadPaneKeys = new Set<string>()
  const visitUnread = (paneKey: string): MarkBadgeKind => {
    if (!unreadChats?.has(paneKey)) {
      return null
    }
    unreadPaneKeys.add(paneKey)
    return 'unread'
  }
  let overflowBadge: MarkBadgeKind = null
  for (let index = 0; index < totalCount; index++) {
    const row = rootRows[index]
    const badge = resolveSubtreeBadge(
      row,
      index,
      signalLines,
      getSignalByPaneKey,
      childrenByParentPaneKey,
      visitUnread
    )
    if (index < displayCount) {
      marks.push({ paneKey: row.paneKey, kind: row.agentType, badge })
    } else {
      overflowBadge = moreUrgentBadge(overflowBadge, badge)
    }
    rootDotStates.push(promoteDotStateForBadge(rowEffectiveDotState(row), badge))
  }

  return { marks, totalCount, unreadCount: unreadPaneKeys.size, overflowBadge, rootDotStates }
}
