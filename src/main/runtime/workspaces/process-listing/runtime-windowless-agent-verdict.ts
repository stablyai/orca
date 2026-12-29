import type { ActivityMarks } from '#shared/agent-status/activity-marks/activity-mark-patch'
import { isAgentStatusFresh } from '#shared/agent-status/contracts/agent-status-freshness'
import { agentVerdictDisplayMark } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import type {
  AgentListStatus,
  AgentListVerdict
} from '#shared/agent-status/presentation/agent-list-status'
import { resolveDecayedAgentRowState } from '#shared/agent-status/presentation/agent-row-decay-state'
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import {
  isWindowlessAgentCleared,
  isWindowlessAgentUnread
} from '#shared/agent-status/presentation/agent-turn-unread'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import type { RuntimeWorktreeAgentRow } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeWorktreeAgentSource } from './runtime-worktree-agent-source'
import {
  connectionEvidenceHostId,
  type RuntimeWorktreePsSummaryLookup
} from './runtime-worktree-summary-paths'

const UNLISTED: AgentListVerdict = { listed: false }
const RUNNING_STATUSES = new Set(['working', 'monitoring', 'waiting', 'blocked', 'permission'])

type WindowlessContext = {
  rowSources: ReadonlyMap<string, RuntimeWorktreeAgentSource>
  orchestrationByPaneKey: Record<string, { parentPaneKey?: string | null }> | null | undefined
  getSummary: RuntimeWorktreePsSummaryLookup
  marks: ActivityMarks
  now: number
}
type TurnSource = Pick<
  RuntimeWorktreeAgentSource,
  | 'state'
  | 'stateStartedAt'
  | 'attentionTurnAt'
  | 'restoredUnconfirmed'
  | 'quiet'
  | 'lastAssistantMessage'
>

function windowlessAttentionTurn(s: TurnSource) {
  return {
    state: s.state,
    stateStartedAt: s.stateStartedAt,
    ...(s.quiet ? { quiet: true as const } : {}),
    ...(s.lastAssistantMessage ? { lastAssistantMessage: s.lastAssistantMessage } : {}),
    ...(s.restoredUnconfirmed ? { restoredUnconfirmed: true as const } : {}),
    ...(s.attentionTurnAt !== undefined
      ? {
          sessionBoundary: true as const,
          ...(s.attentionTurnAt > 0 ? { stateHistory: [{ startedAt: s.attentionTurnAt }] } : {})
        }
      : {})
  }
}

function hasListedWindowlessParent(
  paneKey: string,
  parentPaneKey: string,
  args: WindowlessContext
): boolean {
  const parent = parentPaneKey === paneKey ? undefined : args.rowSources.get(parentPaneKey)
  if (
    !parent?.worktreeId ||
    !args.getSummary(parent.worktreeId, connectionEvidenceHostId(parent.connectionId)) ||
    isWindowlessAgentCleared(windowlessAttentionTurn(parent), args.marks, parent.paneKey)
  ) {
    return false
  }
  const seen = new Set([paneKey, parentPaneKey])
  for (
    let cursor = args.orchestrationByPaneKey?.[parentPaneKey]?.parentPaneKey ?? null;
    cursor;
    cursor = args.orchestrationByPaneKey?.[cursor]?.parentPaneKey ?? null
  ) {
    if (cursor === paneKey) {
      return false
    }
    if (seen.has(cursor)) {
      break
    }
    seen.add(cursor)
  }
  return true
}

/** Synthesize the Agents-list verdict from host marks when no desktop window publishes verdicts. */
export function windowlessAgentListVerdict(
  row: RuntimeWorktreeAgentRow,
  source: TurnSource,
  args: WindowlessContext
): AgentListVerdict {
  const turn = windowlessAttentionTurn(source)
  if (isWindowlessAgentCleared(turn, args.marks, row.paneKey)) {
    return UNLISTED
  }
  const mark = agentVerdictDisplayMark(row)
  const status: AgentListStatus =
    mark ??
    (row.state === 'done'
      ? 'done'
      : !isAgentStatusFresh(row, args.now)
        ? resolveDecayedAgentRowState(row, row.hasLivePty === true)
        : row.state === 'working'
          ? row.workingMode === 'monitoring'
            ? 'monitoring'
            : 'working'
          : row.state === 'blocked' || row.state === 'waiting'
            ? row.state
            : 'idle')
  const baseTimeAt =
    row.state !== 'done' && row.mainAgent && mark === 'failed'
      ? row.mainAgent.stateStartedAt
      : row.stateStartedAt
  const sortAt =
    source.attentionTurnAt && source.attentionTurnAt > 0 ? source.attentionTurnAt : baseTimeAt
  const childOf =
    row.parentPaneKey &&
    !row.restoredParent &&
    hasListedWindowlessParent(row.paneKey, row.parentPaneKey, args)
      ? row.parentPaneKey
      : undefined
  return {
    listed: true,
    status,
    unread: isWindowlessAgentUnread(turn, args.marks, row.paneKey),
    clearable: row.state === 'done',
    sortAt,
    title:
      row.conversationName?.trim() ||
      row.displayName?.trim() ||
      row.taskTitle?.trim() ||
      getAgentRowPrimaryText({ prompt: row.prompt }) ||
      formatAgentTypeLabel(row.agentType),
    ...(childOf
      ? { childOf, ...(!RUNNING_STATUSES.has(status) ? { foldedChild: true as const } : {}) }
      : {})
  }
}
