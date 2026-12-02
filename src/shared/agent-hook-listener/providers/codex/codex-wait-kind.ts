import type {
  AgentStatusState,
  AgentWaitKind
} from '../../../agent-status/contracts/agent-status-types'
import type { ToolSnapshot } from '../../listener-event'
import { hookWaitKind } from '../../../agent-status/lifecycle/agent-wait-kind'

/** An open async question is a question; other waits follow the hook event. */
export function codexWaitKind(
  stateName: AgentStatusState,
  eventName: unknown,
  snapshot: ToolSnapshot,
  hookPayload: Record<string, unknown>,
  asyncQuestion: unknown
): AgentWaitKind | undefined {
  if (stateName !== 'waiting') {
    return undefined
  }
  return asyncQuestion
    ? 'question'
    : hookWaitKind(eventName, snapshot.toolName, hookPayload.notification_type)
}
