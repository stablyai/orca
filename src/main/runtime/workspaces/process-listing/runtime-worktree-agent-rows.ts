import type { ActivityMarks } from '../../../../shared/agent-status/activity-marks/activity-mark-patch'
import {
  isFreshNonDoneAgentStatus,
  isAgentStatusFresh
} from '../../../../shared/agent-status/contracts/agent-status-freshness'
import { windowlessAgentListVerdict } from './runtime-windowless-agent-verdict'

import { runtimeWorktreeAgentRowForked } from './runtime-worktree-agent-row-fork'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsSummary
} from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import type {
  AgentListPublication,
  AgentListVerdict
} from '../../../../shared/agent-status/presentation/agent-list-status'
import type { AgentListFallbackMarks } from '../../client/agent-list-verdict-mirror'
import { mergeWorktreeSummaryStatus } from './runtime-worktree-status-projection'
import {
  resolveRuntimeWorktreeSidebarStatus,
  terminalTitleEvidenceMatchesSource
} from './runtime-worktree-sidebar-status'
import {
  connectionEvidenceHostId,
  type RuntimeWorktreePsSummaryLookup
} from './runtime-worktree-summary-paths'
import type { RuntimeTerminalTitleEvidence } from './runtime-worktree-ps-activity'
import type { RuntimeWorktreeAgentSource } from './runtime-worktree-agent-source'
import { structuredAgentSessionIdFromTabId } from '../../../../shared/agent-session/view/structured-agent-session-tab-id'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../shared/agent-session/identity/orca-session-address'

import {
  agentVerdictDisplayMark,
  workerHidesTurnFault,
  type AgentRowWorkerFacts
} from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { AgentMainAgentStatus } from '#shared/agent-status/lifecycle/main-agent-status'

type OrchestrationDisplay = AgentRowWorkerFacts & {
  taskTitle?: string | null
  displayName?: string | null
  parentPaneKey?: string | null
  restoredParentPaneKey?: string
}

/** A running worker's lead fault orchestration does not report is not its verdict on the phone either. */
function rowMainAgent(
  mainAgent: AgentMainAgentStatus,
  orchestration: OrchestrationDisplay | undefined
): AgentMainAgentStatus {
  if (
    !workerHidesTurnFault(orchestration) ||
    agentVerdictDisplayMark({ state: 'done', mainAgent }) !== 'failed'
  ) {
    return mainAgent
  }
  const { outcome: _outcome, failure: _failure, ...rest } = mainAgent
  return rest
}

/** A terminal agent by its handle; a chat by its Orca session address. */
function agentAddress(source: RuntimeWorktreeAgentSource): string | undefined {
  if (source.terminalHandle) {
    return source.terminalHandle
  }
  const sessionId =
    source.structuredHost && source.tabId ? structuredAgentSessionIdFromTabId(source.tabId) : null
  return sessionId && isOrcaSessionId(sessionId) ? formatOrcaSessionAddress(sessionId) : undefined
}

const UNLISTED: AgentListVerdict = { listed: false }

/** A pane the window gave no verdict is not in its list, unless it changed after the window last looked. */
function agentListVerdict(
  agentList: AgentListPublication,
  source: RuntimeWorktreeAgentSource
): AgentListVerdict | undefined {
  return (
    agentList.verdicts[source.paneKey] ??
    (source.updatedAt > agentList.publishedAt ? undefined : UNLISTED)
  )
}

/**
 * The window's verdict with a read or clear the host took without it (`agentActivity.*` while the window didn't
 * answer), as the window applies one: past every event the row holds (`sortAt`) and the agent's current state, which
 * a window that isn't answering may not have published. A live row is never cleared.
 */
export function withFallbackActivity(
  verdict: AgentListVerdict,
  source: Pick<RuntimeWorktreeAgentSource, 'state' | 'stateStartedAt'>,
  fallback: AgentListFallbackMarks | undefined
): AgentListVerdict {
  if (!fallback || !verdict.listed) {
    return verdict
  }
  const through = Math.max(verdict.sortAt, source.stateStartedAt)
  // The window's verdict may predate a turn it never published: only a settled agent is cleared.
  if (verdict.clearable && source.state === 'done' && (fallback.cleared ?? 0) >= through) {
    return UNLISTED
  }
  if (
    fallback.unread !== undefined &&
    fallback.unread > (fallback.read ?? 0) &&
    (source.state !== 'working' || fallback.unread === source.stateStartedAt)
  ) {
    return verdict.unread ? verdict : { ...verdict, unread: true }
  }
  return verdict.unread && (fallback.read ?? 0) >= through ? { ...verdict, unread: false } : verdict
}

/** A row's names as `worktree.ps` lists them. `parent`: the listed pane its orchestration names
 *  as parent, if any. */
export function runtimeWorktreeAgentRowNames<T extends Pick<RuntimeWorktreeAgentSource, 'tabId'>>(
  source: T,
  orchestration: OrchestrationDisplay | undefined,
  parent: Pick<RuntimeWorktreeAgentSource, 'tabId'> | undefined,
  conversationName: ((source: T) => string | null) | undefined
): Pick<RuntimeWorktreeAgentRow, 'taskTitle' | 'displayName'> & {
  conversationName: string | null
} {
  return {
    taskTitle: orchestration?.taskTitle ?? null,
    displayName: orchestration?.displayName ?? null,
    // Like desktop lineage, a listed child running in its parent's tab does not own that tab's name.
    conversationName:
      parent && parent.tabId === source.tabId ? null : (conversationName?.(source) ?? null)
  }
}

function nestingOf(
  orchestration: OrchestrationDisplay | undefined
): Pick<RuntimeWorktreeAgentRow, 'parentPaneKey' | 'restoredParent'> {
  const restored = orchestration?.restoredParentPaneKey
  return restored
    ? { parentPaneKey: restored, restoredParent: true }
    : { parentPaneKey: orchestration?.parentPaneKey ?? null }
}

export function attachRuntimeWorktreeAgentRows(args: {
  summaries: Map<string, RuntimeWorktreePsSummary>
  rowSources: ReadonlyMap<string, RuntimeWorktreeAgentSource>
  terminalTitleEvidenceByRow: ReadonlyMap<
    RuntimeWorktreePsSummary,
    readonly RuntimeTerminalTitleEvidence[]
  >
  orchestrationByPaneKey: Record<string, OrchestrationDisplay> | null | undefined
  getSummary: RuntimeWorktreePsSummaryLookup
  conversationName?: (source: RuntimeWorktreeAgentSource) => string | null
  /** The desktop window's Agents-list verdicts; null when no window has published them. */
  agentList?: AgentListPublication | null
  /** Reads, unreads and clears the host took without the window, by pane, newer than its verdicts. */
  agentListFallbacks?: ReadonlyMap<string, AgentListFallbackMarks>
  /** The host's own activity marks, given only when there is no `agentList` and only to the owner. */
  hostMarks?: ActivityMarks | null
}): void {
  const { rowSources } = args
  const now = Date.now()
  const rowsBySummary = new Map<RuntimeWorktreePsSummary, RuntimeWorktreeAgentRow[]>()
  const forked = runtimeWorktreeAgentRowForked()
  for (const source of rowSources.values()) {
    const { worktreeId } = source
    if (!worktreeId) {
      continue
    }
    const summary = args.getSummary(worktreeId, connectionEvidenceHostId(source.connectionId))
    if (!summary) {
      continue
    }
    const orchestration = args.orchestrationByPaneKey?.[source.paneKey]
    const nesting = nestingOf(orchestration)
    const { parentPaneKey } = nesting
    const { taskTitle, displayName, conversationName } = runtimeWorktreeAgentRowNames(
      source,
      orchestration,
      parentPaneKey ? rowSources.get(parentPaneKey) : undefined,
      args.conversationName
    )
    const address = agentAddress(source)
    const row: RuntimeWorktreeAgentRow = {
      paneKey: source.paneKey,
      ...(address ? { address } : {}),
      ...(source.orcaSessionId ? { orcaSessionId: source.orcaSessionId } : {}),
      ...nesting,
      state: source.state,
      ...(source.workingMode ? { workingMode: source.workingMode } : {}),
      agentType: source.agentType,
      prompt: source.prompt,
      taskTitle,
      displayName,
      ...(conversationName ? { conversationName } : {}),
      ...(conversationName && forked(source.tabId) ? { conversationForked: true as const } : {}),
      lastAssistantMessage: source.lastAssistantMessage,
      ...(source.botLatestRequest !== undefined
        ? { botLatestRequest: source.botLatestRequest }
        : {}),
      toolName: source.toolName,
      toolInput: source.toolInput,
      interrupted: source.interrupted,
      ...(source.mainAgent ? { mainAgent: rowMainAgent(source.mainAgent, orchestration) } : {}),
      stateStartedAt: source.stateStartedAt,
      updatedAt: source.updatedAt,
      ...(source.children !== undefined ? { children: source.children } : {}),
      ...(source.subagents !== undefined ? { subagents: source.subagents } : {}),
      ...(source.structuredHost === 'owned' ? { structuredHostOwned: true as const } : {}),
      ...(source.hasLivePty ? { hasLivePty: true as const } : {}),
      ...(source.programStatus ? { programStatus: source.programStatus } : {})
    }
    if (source.children !== undefined || source.subagents !== undefined) {
      row.subagentObservation = isAgentStatusFresh(row, now) ? 'live' : 'unverifiable'
    }
    if (args.agentList) {
      const activity = agentListVerdict(args.agentList, source)
      if (activity) {
        row.activity = withFallbackActivity(
          activity,
          source,
          args.agentListFallbacks?.get(source.paneKey)
        )
      }
    } else if (args.hostMarks) {
      row.activity = windowlessAgentListVerdict(row, source, {
        rowSources,
        orchestrationByPaneKey: args.orchestrationByPaneKey,
        getSummary: args.getSummary,
        marks: args.hostMarks,
        now
      })
    }
    const rows = rowsBySummary.get(summary)
    if (rows) {
      rows.push(row)
    } else {
      rowsBySummary.set(summary, [row])
    }
  }
  for (const [summary, rows] of rowsBySummary) {
    rows.sort((a, b) => a.stateStartedAt - b.stateStartedAt)
    summary.agents = rows
    let hasForegroundWorkingAgent = false
    const monitoringSources: RuntimeWorktreeAgentSource[] = []
    for (const row of rows) {
      if (!isFreshNonDoneAgentStatus(row, now)) {
        continue
      }
      summary.hasHostSidebarActivity = true
      if (row.state === 'working') {
        if (row.workingMode === 'monitoring') {
          const source = rowSources.get(row.paneKey)
          if (source) {
            monitoringSources.push(source)
          }
        } else {
          hasForegroundWorkingAgent = true
        }
      } else {
        mergeWorktreeSummaryStatus(summary, 'permission')
      }
    }
    if (hasForegroundWorkingAgent || monitoringSources.length > 0) {
      const hasIndependentWorkingTerminal = (
        args.terminalTitleEvidenceByRow.get(summary) ?? []
      ).some(
        (evidence) =>
          evidence.status === 'working' &&
          monitoringSources.every((source) => !terminalTitleEvidenceMatchesSource(evidence, source))
      )
      mergeWorktreeSummaryStatus(
        summary,
        'working',
        hasForegroundWorkingAgent || hasIndependentWorkingTerminal ? undefined : 'monitoring'
      )
    }
  }
  for (const summary of args.summaries.values()) {
    summary.sidebarStatus = resolveRuntimeWorktreeSidebarStatus(
      summary,
      now,
      args.terminalTitleEvidenceByRow.get(summary) ?? [],
      (paneKey) => rowSources.get(paneKey)
    )
  }
}
