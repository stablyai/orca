import { defineMethod } from '../../../core'
import { ORCAD_END_HOST_CHATS_METHOD } from '../../../../../../shared/remote-runtime/orcad-lifecycle/orcad-end-host-chats-contract'
import { endStructuredAgentSessionHostChats } from '../../../../agent-session/lifecycle/structured-agent-session-host-chat-ending'

/** Removing a host ends its chats as it ends its terminals; the host itself stays up. */
export const STRUCTURED_AGENT_SESSION_END_HOST_CHATS_METHOD = defineMethod({
  name: ORCAD_END_HOST_CHATS_METHOD,
  permission: 'workspace',
  share: 'not-shared',
  params: null,
  handler: () => endStructuredAgentSessionHostChats()
})
