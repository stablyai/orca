import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { AgentSessionWorkspaceKind } from '../agent-session-record'
import type { StructuredAgentId } from '../provider-handles/agent-session-provider-handle'
import type { AgentSessionRestartActivity } from '../stopping/agent-session-restart-activity'
import type {
  AgentSessionResumeFailureOutcome,
  AgentSessionResumeMarkerTrigger
} from './agent-session-resume-marker'

/** A chat a restart cut off, as clients read it. */
export type AgentSessionRestartOffer = {
  sessionId: string
  workspaceId: string
  /** Older clients without registered-agent support receive only Claude/Codex offers. */
  agent: StructuredAgentId
  trigger: AgentSessionResumeMarkerTrigger
  latestPrompt: string
  recordedAt: number
  /** Optional on the wire: an older host omits them, and a row must still render. */
  executionHostId?: ExecutionHostId
  workspaceKind?: AgentSessionWorkspaceKind
  model?: string
  /** What the chat was doing, snapshotted by the host as it stopped; an older host omits it. */
  activity?: AgentSessionRestartActivity
  /** A terminal worker offered beside the chats: there is no chat to open. */
  surface?: 'terminal'
}

/** Keep refused/unconfirmed offers until manual continuation, successful retry, dismissal or chat closure. */
export type AgentSessionRestartFailure = AgentSessionRestartOffer & {
  failedAt: number
  outcome: AgentSessionResumeFailureOutcome
  /** Preserve host/provider reason codes; use agent_session_restart_request_failed for locally lost requests. */
  reason: string
  /** Whether a retry would run at all; an older host omits it and the reason decides alone. */
  retryable?: boolean
}

export type AgentSessionRestartContinued = {
  sessionId: string
  outcome: 'continued' | 'pending' | 'unknown' | 'refused'
}
