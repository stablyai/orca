import type { AgentSessionWorkspaceKind } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  restartActivityOnlyWaitsOnPerson,
  type AgentSessionRestartActivity
} from '../../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-activity'
import type { StructuredAgentId } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

export type ResumeCandidate = {
  sessionId: string
  workspaceId: string
  /** Older clients without registered-agent support receive only Claude/Codex offers. */
  agent: StructuredAgentId
  trigger: 'quit' | 'update' | 'crash'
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
export type ResumeFailure = ResumeCandidate & {
  failedAt: number
  outcome: 'refused' | 'unconfirmed'
  /** Preserve host/provider reason codes; use agent_session_restart_request_failed for locally lost requests. */
  reason: string
  /** Whether a retry would run at all; an older host omits it and the reason decides alone. */
  retryable?: boolean
}

export type ResumeWorkspaceGroup = {
  workspaceId: string
  candidates: ResumeCandidate[]
}

export type ResumeWorkspaceNode = {
  group: ResumeWorkspaceGroup
  children: ResumeWorkspaceNode[]
}

export function resumeWorkspaceCandidates(node: ResumeWorkspaceNode): ResumeCandidate[] {
  return [...node.group.candidates, ...node.children.flatMap(resumeWorkspaceCandidates)]
}

export type ResumeSelectionState = {
  checked: boolean | 'indeterminate'
  selectedCount: number
  total: number
}

export function resumeSelectionState(
  sessionIds: readonly string[],
  selected: ReadonlySet<string>
): ResumeSelectionState {
  const selectedCount = sessionIds.filter((sessionId) => selected.has(sessionId)).length
  const total = sessionIds.length
  const checked =
    total > 0 && selectedCount === total ? true : selectedCount > 0 ? 'indeterminate' : false
  return { checked, selectedCount, total }
}

export function toggleResumeSelection(
  sessionIds: readonly string[],
  state: ResumeSelectionState,
  onToggle: (sessionId: string, checked: boolean) => void
): void {
  const next = state.selectedCount < state.total
  for (const sessionId of sessionIds) {
    onToggle(sessionId, next)
  }
}

export function allResumeSessionIds(candidates: readonly ResumeCandidate[]): string[] {
  return candidates.map((candidate) => candidate.sessionId)
}

/** Chats that were working; chats waiting on the person stay offered until they choose. */
export function launchResumeSessionIds(candidates: readonly ResumeCandidate[]): string[] {
  return allResumeSessionIds(
    candidates.filter((candidate) => !restartActivityOnlyWaitsOnPerson(candidate.activity))
  )
}
