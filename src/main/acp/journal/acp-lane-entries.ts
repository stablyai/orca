import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { ProviderTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { AcpChildStops, AcpDialect } from '../acp-dialects/acp-dialect'
import type { AcpLocalPidProbe } from '../timeline/acp-background-task-timeline'
import { acpPromptTurnId } from '../timeline/acp-prompt-turns'

export type AcpStructuredLaneDeps = {
  sink: ProviderTimelineSink
  sessionId: string
  agent: string
  agentName: string
  generation: string
  /** A relayed agent's requests are its process's: a reattach keeps their cards. */
  requestGeneration?: string
  providerSessionId: string
  dialect: AcpDialect
  logger: StructuredAgentSessionLogger
  /** First provider event confirms receipt of an Orca send. */
  onInputAccepted: (clientMessageId: string) => void
  /** Permanent sink refusal prevents further journaling. */
  onFailed: (reason: string) => void
  onChildWorkEvidence?: (evidence: AgentChildWorkEvidence[]) => void
  onChildWorkFailure?: (error: unknown) => void
  now?: () => number
  childStops?: () => AcpChildStops
  /** An agent-started turn ended (quiet, Stop or a send): its messages stream no more. */
  onAgentTurnEnded?: () => void
  /** An unprompted agent turn settled a session-loss notice. */
  onSessionLost?: (error: Error) => void
  /** Present only when the provider child shares this OS PID namespace. */
  probeLocalPid?: AcpLocalPidProbe
}

// Publish child-work evidence only after preceding journal events commit.
export type AcpLaneEntry =
  | ProviderTimelineEvent
  | { type: 'subagent.work'; evidence: AgentChildWorkEvidence[] }
  | { type: 'ownership.publish'; publish: () => void }
  | { type: 'turn.adopt'; turn: string; userItemId: string; at: number }

export function dropPendingAcpRequests(entries: readonly AcpLaneEntry[]): void {
  for (const entry of entries) {
    if (entry.type === 'request.open') {
      entry.onDropped?.()
    }
  }
}

export function hasPendingAcpDiagnostic(
  entries: readonly AcpLaneEntry[],
  providerSessionId: string,
  clientMessageId: string
): boolean {
  const turn = acpPromptTurnId(clientMessageId)
  return entries.some(
    (event) =>
      event.type === 'item.update' &&
      event.body.kind === 'status' &&
      !event.producer &&
      event.join?.thread === providerSessionId &&
      event.join.turn === turn
  )
}
