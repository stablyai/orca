import { isHistoricalActivityState } from './activity-event-state'
import type { AgentStateHistoryEntry } from '#shared/agent-status/lifecycle/agent-state-history'
import type {
  AgentStatusEntry,
  AgentStatusState as ActivityEventState
} from '#shared/agent-status/contracts/agent-status-types'
import { agentAttentionTurnAt } from '#shared/agent-status/presentation/agent-turn-unread'
import type { Repo } from '#shared/repository/repo-types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '#shared/worktree/types'
import type { ActivityEvent, ActivityLiveAgentState } from '../threads/activity-thread-types'

import { EVENTS_PER_PANE_CAP } from './activity-event-cap'

function historyEntrySnapshot(
  entry: AgentStatusEntry,
  history: AgentStateHistoryEntry
): AgentStatusEntry {
  return {
    ...entry,
    state: history.state,
    prompt: history.prompt,
    updatedAt: history.startedAt,
    stateStartedAt: history.startedAt,
    attentionTurnAt: history.attentionTurnAt,
    stateHistory: [],
    toolName: undefined,
    toolInput: undefined,
    lastAssistantMessage: undefined,
    interrupted: history.interrupted,
    // The live row's main agent belongs to its current state, not to this snapshot.
    mainAgent: history.mainAgent
  }
}

/** The pane's retained history, newest first. */
export function newestActivityHistoryEntries(
  history: readonly AgentStateHistoryEntry[]
): AgentStateHistoryEntry[] {
  const newest: AgentStateHistoryEntry[] = []
  for (let i = history.length - 1; i >= 0 && newest.length < EVENTS_PER_PANE_CAP; i -= 1) {
    if (isHistoricalActivityState(history[i].state)) {
      newest.push(history[i])
    }
  }
  return newest
}

type PaneEventInputs = {
  entry: AgentStatusEntry
  worktree: Worktree
  repo: Repo | null
  tab: TerminalTab
  agentType: AgentStatusEntry['agentType']
  agentAlive: boolean
  acknowledgedAt: number
  clearedAt: number
  liveState: ActivityLiveAgentState | null
  migrationUnsupportedPtyId?: string
}

/** Build one pane's activity events (bounded by the per-pane cap, cutoff applied). */
export function buildPaneActivityEvents(args: PaneEventInputs): ActivityEvent[] {
  const events: ActivityEvent[] = []
  const seenIds = new Set<string>()
  const append = (
    state: ActivityEventState,
    timestamp: number,
    observedAt: number,
    turnAt: number,
    entry: AgentStatusEntry
  ): void => {
    // Why observedAt: an answered ask returns done to its turn's end, repeating that done's time.
    const id = `agent:${entry.paneKey}:${state}:${observedAt}`
    if (seenIds.has(id)) {
      return
    }
    seenIds.add(id)
    events.push({
      id,
      state,
      timestamp,
      observedAt,
      worktree: args.worktree,
      repo: args.repo,
      entry,
      tab: args.tab,
      agentType: args.agentType ?? 'unknown',
      agentAlive: args.agentAlive,
      migrationUnsupportedPtyId: args.migrationUnsupportedPtyId,
      // The cutoff counts too: a quiet answer after it can still show a cleared reply.
      unread: Math.max(args.acknowledgedAt, args.clearedAt) < turnAt
    })
  }

  // Visit the newest state first: two completions can share an observation time and therefore an id.
  // Monitoring live turns surface only via the 'monitoring' snapshot, never as a working event.
  const currentState =
    args.liveState === 'working' || isHistoricalActivityState(args.entry.state)
      ? args.entry.state
      : null
  if (
    currentState !== null &&
    args.entry.sessionBoundary !== true &&
    args.entry.stateStartedAt > args.clearedAt
  ) {
    append(
      currentState,
      args.entry.stateStartedAt,
      args.entry.stateObservedAt ?? args.entry.stateStartedAt,
      agentAttentionTurnAt(args.entry),
      args.entry
    )
  }
  for (const history of newestActivityHistoryEntries(args.entry.stateHistory)) {
    if (history.startedAt <= args.clearedAt) {
      continue
    }
    append(
      history.state as ActivityEventState,
      history.startedAt,
      history.observedAt ?? history.startedAt,
      history.attentionTurnAt ?? history.startedAt,
      historyEntrySnapshot(args.entry, history)
    )
  }

  return events.toReversed()
}
