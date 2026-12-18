import type {
  AgentStatusState,
  AgentWaitKind
} from '../../../agent-status/contracts/agent-status-types'
import type { ToolSnapshot } from '../../listener-event'
import { readString } from '../../tool-input-preview'
import { hookWaitKind } from '../../../agent-status/lifecycle/agent-wait-kind'

/** An open async question is a question. A child that owns the wait uses its own tool; the cached snapshot still names the root's last one. */
export function codexWaitKind(
  options: { stateName: AgentStatusState; updateLead: boolean },
  eventName: unknown,
  snapshot: ToolSnapshot,
  hookPayload: Record<string, unknown>,
  asyncQuestion: unknown,
  lead: { state: AgentStatusState } | undefined
): AgentWaitKind | undefined {
  if (options.stateName !== 'waiting') {
    return undefined
  }
  if (asyncQuestion) {
    return 'question'
  }
  const toolName =
    options.updateLead || lead?.state === 'waiting'
      ? snapshot.toolName
      : (readString(hookPayload, 'tool_name') ?? readString(hookPayload, 'name'))
  return hookWaitKind(eventName, toolName, hookPayload.notification_type)
}
