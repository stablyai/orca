import { AGENT_CONVERSATION_REFUSAL_CODES as CODES } from '../../../shared/agent-conversations/agent-conversation-contracts'
import {
  resolveLineageRunningSession,
  type LineageRunningSession
} from '../orchestration/addressing/session-lineage/structured-session-lineage'
import type { ResolvedAgentConversation } from './agent-conversation-address'
import { AgentConversationRefusal } from './agent-conversation-refusal'

/** How each `orca agent` verb ends its refusals when a chat's current conversation is elsewhere or unproven. */
const VERB_WORDING = {
  read: {
    there: 'Read it there',
    afterClear: '. Open the agent in Orca and try reading it again.',
    suffix: ''
  },
  send: {
    there: 'Send to it there',
    afterClear: '. Open the agent in Orca and try again.',
    suffix: ' Nothing was sent.'
  },
  open: {
    there: 'Open it there',
    afterClear: ", so it can't tell which chat to open.",
    suffix: ''
  }
} as const

/** The session that continues the conversation now (a /clear root answers with its current chat),
 *  or the verb's refusal when it runs on another host or its /clear lineage can't be proved. */
export function requireChatRunningHere(
  resolved: Extract<ResolvedAgentConversation, { kind: 'chat' }>,
  verb: keyof typeof VERB_WORDING
): Extract<LineageRunningSession, { kind: 'here' }> {
  const { record, store, orcaSessionId } = resolved
  const running = resolveLineageRunningSession(store, record.sessionId)
  const wording = VERB_WORDING[verb]
  if (running.kind === 'other-host') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Agent ${orcaSessionId} runs on another host. ${wording.there}, or add \`--environment <host>\`.${wording.suffix}`
    )
  }
  if (running.kind === 'unverifiable') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Orca can't verify agent ${orcaSessionId}'s current conversation after /clear${wording.afterClear}${wording.suffix}`
    )
  }
  return running
}
