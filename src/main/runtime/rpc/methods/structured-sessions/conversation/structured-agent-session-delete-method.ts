import { defineMethod } from '../../../core'
import { defineLayoutWriteMethod } from '../../../layout-write-method'
import {
  ChatDeleteParams,
  OptionsParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import {
  deleteOrcaChat,
  readOrcaChatDeleteOptions
} from '../../../../../native-chat/chat-deletion/orca-chat-delete'
import { ownerOnly } from '../../bots-caller-gates'
import { requireStructuredCapability } from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_DELETE_METHOD = defineLayoutWriteMethod({
  // The host removes the chat and applies the optional history operation after its commit.
  name: 'agentSession.delete',
  permission: 'workspace',
  share: 'not-shared',
  params: ChatDeleteParams,
  handler: async (params, ctx) => {
    requireStructuredCapability(ctx)
    ownerOnly(ctx, 'Only the owner deletes chats, in Orca.')
    return deleteOrcaChat(ctx.runtime, params.sessionId, params.providerAction)
  }
})

export const STRUCTURED_AGENT_SESSION_DELETE_OPTIONS_METHOD = defineMethod({
  name: 'agentSession.deleteOptions',
  permission: 'workspace',
  share: 'not-shared',
  params: OptionsParams,
  handler: async (params, ctx) => {
    requireStructuredCapability(ctx)
    ownerOnly(ctx, 'Only the owner can delete chats in Orca.')
    return readOrcaChatDeleteOptions(ctx.runtime, params.sessionId)
  }
})
