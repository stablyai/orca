import { isBotGroupMemberSession } from '../../../bots/groups/bot-group'
import { nativeChatRewindOffered } from '../../../native-chat/transcript/turns/native-chat-rewind-eligibility'
import {
  agentSessionRewindReasonNotice,
  type AgentSessionRewindInput,
  type AgentSessionRewindNotice
} from './agent-session-rewind-request-types'

/** Why this chat cannot rewind right now; null when it can. */
export function agentSessionRewindBlockedNotice(
  input: AgentSessionRewindInput
): AgentSessionRewindNotice | null {
  // A group member's composer is read-only, so the message handed back could never be resent.
  if (isBotGroupMemberSession(input.sessionId)) {
    return agentSessionRewindReasonNotice('unsupported')
  }
  if (input.hostBlockedReason) {
    return agentSessionRewindReasonNotice(input.hostBlockedReason)
  }
  if (input.support?.supported === false && !nativeChatRewindOffered(input.support)) {
    return agentSessionRewindReasonNotice(input.support.reason)
  }
  const { state } = input
  if (!input.support || !state.epoch || state.fence === null || state.status !== 'ready') {
    return 'unavailable'
  }
  return input.blocked ? 'busy' : null
}
