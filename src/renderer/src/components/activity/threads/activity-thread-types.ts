import type { AgentListStatus as AgentDotState } from '../../../../../shared/agent-status/presentation/agent-list-status'
import type {
  AgentStatusEntry,
  AgentStatusState,
  AgentType
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { ActivityPortalReadinessStatus } from '../terminal-portal/activity-portal-readiness-oscillation'

type ActivityEventState = AgentStatusState
export type ActivityHookLiveAgentState = Extract<
  AgentStatusState,
  'working' | 'blocked' | 'waiting'
>
export type ActivityLiveAgentState = ActivityHookLiveAgentState | 'monitoring' | 'unverifiable'
export type ActivityEvent = {
  id: string
  state: ActivityEventState
  /** The state's own start time; unread and "Clear completed" compare against it. */
  timestamp: number
  /** When Orca saw the switch into this state; orders the timeline and keys the event. */
  observedAt: number
  worktree: Worktree
  repo: Repo | null
  entry: AgentStatusEntry
  tab: TerminalTab
  agentType: AgentType
  agentAlive: boolean
  migrationUnsupportedPtyId?: string
  unread: boolean
}

export type ActivityLiveAgentSnapshot = {
  state: ActivityLiveAgentState
  timestamp: number
  worktree: Worktree
  repo: Repo | null
  entry: AgentStatusEntry
  tab: TerminalTab
  agentType: AgentType
  migrationUnsupportedPtyId?: string
}

// Why: keyed per agent pane (tab + leaf id), not per workspace, so the list shows one row per agent; paneKey is `${tabId}:${leafId}`.
export type AgentPaneThread = {
  paneKey: string
  paneTitle: string
  worktree: Worktree
  repo: Repo | null
  tab: TerminalTab
  agentType: AgentType
  currentAgentState: ActivityLiveAgentState | null
  currentAgentEntry: AgentStatusEntry | null
  /** The pane's own status row, live or not; its state outranks the newest event's. */
  paneEntry?: AgentStatusEntry
  responsePreview: string
  latestTimestamp: number
  latestEvent: ActivityEvent | null
  events: ActivityEvent[]
  migrationUnsupportedPtyId?: string
  unread: boolean
}

export type ActivityThreadGroup = {
  key: string
  label: string
  state?: AgentDotState
  threads: AgentPaneThread[]
  /** Project groups this heading sits under, outermost first; folding any of them hides it. */
  ancestorKeys?: readonly string[]
  /** Rows under the headings nested in this one. */
  nestedThreadCount?: number
}

export type ActivityTerminalPortalReadiness = {
  target: HTMLElement | null
  paneKey: string | null
  status: ActivityPortalReadinessStatus
}

export type ActivityTerminalPortalDomStatus = {
  ready: boolean
  unavailable: boolean
}

export type ActivityTerminalPortalSlotId = 'primary' | 'secondary'
