import type { AgentSessionRewindSupport } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { isBotGroupMemberSession } from '../../../../shared/bots/groups/bot-group'
import type { StructuredAgentRegistration } from '../providers/structured-agent-registry'

/** Session support may narrow the owner’s declared rewind, never widen it. */
export function structuredRewindSupport(
  sessionId: string,
  owner: StructuredAgentRegistration | null | undefined
): AgentSessionRewindSupport {
  // Older clients still offer rewind in a group member's read-only chat; the host's answer stops them.
  return isBotGroupMemberSession(sessionId) || !owner?.definition.capabilities.rewind
    ? { supported: false, reason: 'unsupported' }
    : owner.definition.capabilities.portableRewind
      ? { supported: true, portable: true }
      : (owner.adapter.rewindSupport?.(sessionId) ?? { supported: true })
}
