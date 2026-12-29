import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { acpPromptTurnId } from '../timeline/acp-prompt-turns'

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
