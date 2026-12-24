import { ConversationCommandParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { recordMobileChatSend } from '../../../../../telemetry/mobile-client-telemetry'
import { defineMethod } from '../../../core'
import {
  ensureStructuredHostInstalled,
  requireStructuredCapability,
  requireStructuredSessionHost,
  structuredCallerFor
} from '../creation/structured-agent-session-gate'

/** A person's slash command runs as their send; the desktop composer counts it as one too. */
export const STRUCTURED_AGENT_SESSION_CONVERSATION_COMMAND_METHOD = defineMethod({
  name: 'agentSession.conversationCommand',
  permission: 'workspace',
  share: 'not-shared',
  params: ConversationCommandParams,
  handler: async (params, ctx) => {
    requireStructuredCapability(ctx)
    if (params.command === 'compact' && params.envelope.sessionId.startsWith('bot-group-')) {
      throw new Error(
        'Send through the group conversation to preserve its audience and provenance.'
      )
    }
    await ensureStructuredHostInstalled(ctx)
    const host = requireStructuredSessionHost(ctx, params.envelope.sessionId)
    await host.revealSession(params.envelope.sessionId)
    const result = await host.conversationCommand(structuredCallerFor(ctx), {
      ...params,
      userSend: true
    })
    recordMobileChatSend(ctx.clientKind, host.sessionAgent(params.envelope.sessionId), result)
    return result
  }
})
