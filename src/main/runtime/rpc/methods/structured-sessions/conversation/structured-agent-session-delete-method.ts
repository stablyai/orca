import { defineLayoutWriteMethod } from '../../../layout-write-method'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'
import { OptionsParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { deleteOrcaChat } from '../../../../../native-chat/chat-deletion/orca-chat-delete'
import { ownerOnly } from '../../bots/access/caller-gates'
import { requireStructuredCapability } from '../creation/structured-agent-session-gate'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const STRUCTURED_AGENT_SESSION_DELETE_METHOD = defineLayoutWriteMethod({
  // Deletes the chat for good on this host: its records, journal and tabs; the agent's transcript stays.
  name: 'agentSession.delete',
  permission: 'workspace',
  share: 'not-shared',
  // Delete chat in an agent's Chats; phones gate on agent-session.delete.phone.v1.
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: OptionsParams,
  handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.delete']> => {
    requireStructuredCapability(ctx)
    ownerOnly(ctx, 'Only the owner deletes chats, in Orca.')
    return deleteOrcaChat(ctx.runtime, params.sessionId)
  }
})
