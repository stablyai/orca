// Pure status projection for a bot whose home is owned by another window.
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { isStructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionStatusSnapshot } from '../../../../shared/agent-session/view/agent-session-status-snapshot-fold'
import { structuredAgentSessionAgentStatus } from '../../../../shared/agent-session/view/structured-agent-session-agent-status'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { structuredAgentSessionDatedMainAgent } from '../../../../shared/agent-session/view/structured-agent-session-status-started-at'
import { decodeAgentChildWorkViews } from '../../../../shared/agent-status/child-work/agent-status-child-work-view-wire'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import {
  continueMainAgentStatus,
  mainAgentTurnInterrupted
} from '../../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import { agentMainAgentVerdict } from '../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import type { BotOthersWorkScope } from '../../../../shared/bots/bot-others-work'
import {
  applyAgentPaneActivityFlags,
  createAgentPaneActivityFlags,
  rankWorktreeStatus,
  type WorktreeStatus
} from '../../../../shared/worktree/row-display/worktree-status-rollup'

const WORKTREE_STATUS_PRIORITY: readonly WorktreeStatus[] = [
  'inactive',
  'active',
  'done',
  'interrupted',
  'unconfirmed',
  'monitoring',
  'working',
  'failed',
  'permission'
]

export const EMPTY_FEED_AGENT_STATUS_ENTRIES: readonly AgentStatusEntry[] = Object.freeze([])

/** Higher-priority status between two rollups, following `rankWorktreeStatus`'s precedence. */
export function higherPriorityWorktreeStatus(
  left: WorktreeStatus,
  right: WorktreeStatus
): WorktreeStatus {
  return WORKTREE_STATUS_PRIORITY.indexOf(right) > WORKTREE_STATUS_PRIORITY.indexOf(left)
    ? right
    : left
}

/** Project one host session summary into the status entry shape sidebar readers expect. */
export function agentStatusEntryFromSessionSummary(
  summary: AgentSessionStatusSummary
): AgentStatusEntry {
  const opened = !summary.status
  const children = decodeAgentChildWorkViews(summary.children)
  const agentStatus = structuredAgentSessionAgentStatus({
    status: summary.status ?? 'idle',
    childWork: children ?? summary.backgroundTasks,
    turnOutcome: summary.turnOutcome,
    ...(summary.stopping ? { stopping: summary.stopping } : {}),
    ...(summary.awaitsAnswer ? { awaitsAnswer: summary.awaitsAnswer } : {}),
    ...(summary.attentionAsksOnlyQuestions
      ? { attentionAsksOnlyQuestions: summary.attentionAsksOnlyQuestions }
      : {})
  })
  const mainAgent = continueMainAgentStatus(
    undefined,
    structuredAgentSessionDatedMainAgent(agentStatus.mainAgent, summary),
    summary.updatedAt
  )
  return {
    paneKey: chatPaneKey(summary.sessionId),
    tabId: structuredAgentSessionTabId(summary.sessionId),
    worktreeId: summary.workspaceId,
    state: agentStatus.state,
    ...(agentStatus.workingMode ? { workingMode: agentStatus.workingMode } : {}),
    mainAgent,
    interrupted: mainAgentTurnInterrupted(mainAgent),
    prompt: summary.latestPrompt,
    agentType: summary.agent,
    terminalTitle: '',
    updatedAt: summary.updatedAt,
    stateStartedAt: summary.updatedAt,
    stateHistory: [],
    structuredHostOwned: true,
    ...(opened ? { sessionBoundary: true } : {}),
    ...(summary.lastAssistantMessage ? { lastAssistantMessage: summary.lastAssistantMessage } : {}),
    ...(children ? { children } : {})
  }
}

/** Live structured-chat entries for `homeWorkspaceId` directly from the host's status feed. */
export function botHomeFeedAgentStatusEntries(
  snapshot: AgentSessionStatusSnapshot,
  homeWorkspaceId: string
): readonly AgentStatusEntry[] {
  const entries: AgentStatusEntry[] = []
  for (const summary of snapshot.values()) {
    if (
      summary.workspaceId !== homeWorkspaceId ||
      !isStructuredAgentId(summary.agent) ||
      isBotGroupMemberSession(summary.sessionId)
    ) {
      continue
    }
    entries.push(agentStatusEntryFromSessionSummary(summary))
  }
  return entries.length > 0 ? entries : EMPTY_FEED_AGENT_STATUS_ENTRIES
}

/** Rank a popped-out bot home's status from local rows plus live session-status feed rows. */
export function rankBotFeedHomeStatus(
  localEntries: readonly AgentStatusEntry[],
  feedEntries: readonly AgentStatusEntry[],
  scope: BotOthersWorkScope,
  localStatus: WorktreeStatus,
  titleStatus: WorktreeStatus
): WorktreeStatus {
  if (feedEntries.length === 0) {
    return localStatus
  }
  const flags = createAgentPaneActivityFlags()
  const seen = new Set<string>()
  for (const entry of localEntries) {
    seen.add(entry.paneKey)
    if (!entry.sessionBoundary && !scope.hasPane(entry.paneKey)) {
      applyAgentPaneActivityFlags(flags, entry)
    }
  }
  for (const entry of feedEntries) {
    if (seen.has(entry.paneKey) || entry.sessionBoundary || scope.hasPane(entry.paneKey)) {
      continue
    }
    applyAgentPaneActivityFlags(flags, entry)
  }
  return rankWorktreeStatus(titleStatus, flags)
}

export function sameFeedAgentStatusEntries(
  previous: readonly AgentStatusEntry[],
  next: readonly AgentStatusEntry[]
): boolean {
  if (previous.length !== next.length) {
    return false
  }
  for (let i = 0; i < next.length; i += 1) {
    const a = previous[i]!
    const b = next[i]!
    if (
      a.paneKey !== b.paneKey ||
      a.state !== b.state ||
      a.workingMode !== b.workingMode ||
      a.updatedAt !== b.updatedAt ||
      a.interrupted !== b.interrupted ||
      a.sessionBoundary !== b.sessionBoundary ||
      a.prompt !== b.prompt ||
      a.lastAssistantMessage !== b.lastAssistantMessage ||
      agentMainAgentVerdict(a) !== agentMainAgentVerdict(b)
    ) {
      return false
    }
  }
  return true
}
