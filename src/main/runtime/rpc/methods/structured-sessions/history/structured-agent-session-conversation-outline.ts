// Negotiate conversation-outline.v1 for the thread's full user-message map; failures fall back to the rail's loaded messages.

import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { OptionsParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

export const STRUCTURED_AGENT_SESSION_CONVERSATION_OUTLINE_METHODS = [
  defineMethod({
    name: 'agentSession.conversationOutline',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: MEMBER_SCOPED },
    params: OptionsParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.conversationOutline']> =>
      (await requireInstalledStructuredHost(ctx, params.sessionId)).conversationOutline(
        params.sessionId
      )
  })
]
