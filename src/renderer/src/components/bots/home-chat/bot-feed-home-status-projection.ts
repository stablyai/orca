// Pure status projection for a bot whose home is owned by another window.
import { agentStatusWaits } from '../chats/bot-waiting-panes'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import { isStructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionStatusSnapshot } from '#shared/agent-session/view/agent-session-status-snapshot-fold'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '#shared/agent-session/view/structured-agent-session-projection'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import {
  agentMainAgentVerdict,
  agentVerdictDisplayMark
} from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import {
  botGroupRoomMembers,
  isBotGroupMemberSession,
  type BotGroup
} from '#shared/bots/groups/bot-group'
import { botGroupStatus } from '#shared/bots/groups/bot-group-status'
import type { BotOthersWorkScope } from '#shared/bots/sharing/bot-others-work'
import {
  applyAgentPaneActivityFlags,
  createAgentPaneActivityFlags,
  type AgentPaneActivityFlags,
  type WorktreeStatus
} from '#shared/worktree/row-display/worktree-status-rollup'
import { rankBotHomeStatus } from '#shared/bots/sidebar/bot-row-status'
import { projectStructuredSessionSummaryFields } from '../../native-chat/session/status/structured-agent-session-status-projection'

export const EMPTY_FEED_AGENT_STATUS_ENTRIES: readonly AgentStatusEntry[] = Object.freeze([])

/** Project one host session summary into the status entry shape sidebar readers expect. */
export function agentStatusEntryFromSessionSummary(
  summary: AgentSessionStatusSummary,
  observation: 'live' | 'unverifiable' = 'live'
): AgentStatusEntry {
  const fields = projectStructuredSessionSummaryFields(summary, summary.agent, observation)
  return {
    ...fields,
    paneKey: chatPaneKey(summary.sessionId),
    tabId: structuredAgentSessionTabId(summary.sessionId),
    worktreeId: summary.workspaceId,
    terminalTitle: '',
    updatedAt: summary.updatedAt,
    stateStartedAt: summary.updatedAt,
    stateHistory: [],
    ...(summary.hostExecutionOwned ? { structuredHostOwned: true as const } : {})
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

/** A group's dot from its members' feed rows, which no window but its room's keeps in the store. */
export function botGroupFeedStatus(
  group: Pick<BotGroup, 'members' | 'threads'>,
  snapshot: AgentSessionStatusSnapshot
): ReturnType<typeof botGroupStatus> {
  const entries = new Map<string, AgentStatusEntry>()
  for (const { sessionId } of botGroupRoomMembers(group).flat()) {
    const summary = snapshot.get(sessionId)
    if (summary) {
      entries.set(chatPaneKey(sessionId), agentStatusEntryFromSessionSummary(summary))
    }
  }
  return botGroupStatus(group, entries, Date.now())
}

/** A home's flags with its panes that wait on someone, whoever they belong to. */
export type HomeFeedActivity = AgentPaneActivityFlags & { waiting: readonly string[] }

export function homeFeedActivity(entries: readonly AgentStatusEntry[]): HomeFeedActivity {
  const flags = createAgentPaneActivityFlags()
  const waiting: string[] = []
  for (const entry of entries) {
    if (!entry.sessionBoundary) {
      applyAgentPaneActivityFlags(flags, entry)
      if (agentStatusWaits(entry)) {
        waiting.push(entry.paneKey)
      }
    }
  }
  return { ...flags, waiting }
}

export function sameHomeFeedActivity(
  left: HomeFeedActivity | undefined,
  right: HomeFeedActivity
): boolean {
  return (
    left !== undefined &&
    left.hasPermission === right.hasPermission &&
    left.hasLiveWorking === right.hasLiveWorking &&
    left.hasLiveMonitoring === right.hasLiveMonitoring &&
    left.hasFailed === right.hasFailed &&
    left.hasInterrupted === right.hasInterrupted &&
    left.hasUnconfirmed === right.hasUnconfirmed &&
    left.hasLiveDone === right.hasLiveDone &&
    left.waiting.length === right.waiting.length &&
    left.waiting.every((key, index) => key === right.waiting[index])
  )
}

/** A home's flags, and its newest rows by pane for reading their turns. */
export type HomeFeedTurns = {
  activity: HomeFeedActivity
  turns: ReadonlyMap<string, AgentStatusEntry>
}

export function homeFeedTurns(entries: readonly AgentStatusEntry[]): HomeFeedTurns {
  return {
    activity: homeFeedActivity(entries),
    // A feed row's own clock is its last update; its main agent's says when the turn ended.
    turns: new Map(
      entries.map((entry) => [
        entry.paneKey,
        { ...entry, stateStartedAt: entry.mainAgent?.stateStartedAt ?? entry.stateStartedAt }
      ])
    )
  }
}

/** Ignores what a running turn keeps updating: only how a turn stands, and when it began or ended. */
export function sameHomeFeedTurns(left: HomeFeedTurns | undefined, right: HomeFeedTurns): boolean {
  return (
    left !== undefined &&
    sameHomeFeedActivity(left.activity, right.activity) &&
    left.turns.size === right.turns.size &&
    [...right.turns].every(([key, b]) => {
      const a = left.turns.get(key)
      return (
        a !== undefined &&
        a.state === b.state &&
        a.sessionBoundary === b.sessionBoundary &&
        agentVerdictDisplayMark(a) === agentVerdictDisplayMark(b) &&
        a.mainAgent?.stateStartedAt === b.mainAgent?.stateStartedAt &&
        (b.state !== 'done' || a.stateStartedAt === b.stateStartedAt)
      )
    })
  )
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
  return rankBotHomeStatus(titleStatus, flags)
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
