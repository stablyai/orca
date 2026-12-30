import type { StructuredAgentSessionBotRequest } from '../../../../shared/agent-session/requests/structured-agent-session-bot-request'
import type { StructuredHostStatus } from '../../../../shared/agent-hook-listener/listener-event'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ParsedAgentStatusPayload } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentChildWorkView } from '../../../../shared/agent-status/child-work/agent-status-child-work-view'
import type { AgentMainAgentStatus } from '../../../../shared/agent-status/lifecycle/main-agent-status'
import type { ProgramStatusFacet } from '../../../../shared/program-status/facet'

export type RuntimeWorktreeAgentSource = Pick<AgentStatusIpcPayload, 'subagents'> & {
  children?: AgentChildWorkView[]
  paneKey: string
  ptyId?: string
  /** Issued handle the hook row was observed under; keys the agentWait lookup. */
  terminalHandle?: string
  tabId?: string
  /** A connected PTY on this host backs the row. */
  hasLivePty?: true
  worktreeId?: string
  /** The status it was read from. */
  status: AgentStatusIpcPayload
  connectionId: string | null
  state: ParsedAgentStatusPayload['state']
  workingMode?: ParsedAgentStatusPayload['workingMode']
  agentType: string | null
  /** Names the provider session whose saved title the row may wear. */
  providerSessionId?: string
  orcaSessionId?: string
  prompt: string
  lastAssistantMessage: string | null
  /** A bot chat's newest request from a person or automation, from its published summary. */
  botLatestRequest?: StructuredAgentSessionBotRequest | null
  toolName: string | null
  toolInput: string | null
  interrupted: boolean
  mainAgent?: AgentMainAgentStatus
  stateStartedAt: number
  /** The turn unread is judged by (`agentAttentionTurnAt`) for a session-boundary idle or a quiet answer; absent when it is `stateStartedAt`. */
  attentionTurnAt?: number
  restoredUnconfirmed?: true
  /** True when backed by a sleeping pane (live paneSleep hook row or saved worktree-sleep record). */
  isSleeping?: true
  /** The agent's last activity (`agentStatusLastActivityAt`); `evidenceObservedAt` is its freshness. */
  updatedAt: number
  evidenceObservedAt?: number
  /** Projected by the structured session host; `owned` rows stay fresh past the staleness window. */
  structuredHost?: StructuredHostStatus
  programStatus?: ProgramStatusFacet
}
