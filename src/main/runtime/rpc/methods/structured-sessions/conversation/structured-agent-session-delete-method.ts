import { BOT_CHAT_ID_PREFIX } from '#shared/bots/chats/bot-chat-row'
import { BotChatDelete } from '#shared/rpc-contract/bots-params'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { botOfToken } from '../../../../../bots/access/bot-of-caller'
import type { BotChatDeleteRequest } from '../../../../../native-chat/chat-deletion/bot-chat-delete'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../../../core'
import { defineLayoutWriteMethod } from '../../../layout-write-method'
import { OptionsParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { deleteOrcaChat } from '../../../../../native-chat/chat-deletion/orca-chat-delete'
import { ownerOnly } from '../../bots/access/caller-gates'
import { requireStructuredCapability } from '../creation/structured-agent-session-gate'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

// Both entry points use the same host deletion. Only owners can stop a running chat.
function deleteChat(ctx: RpcContext, sessionId: string, caller: 'owner' | BotChatDeleteRequest) {
  if (caller === 'owner') {
    requireStructuredCapability(ctx)
    ownerOnly(ctx, 'Only the owner deletes chats, in Orca.')
  }
  return deleteOrcaChat(ctx.runtime, sessionId, caller === 'owner' ? undefined : caller)
}

export const STRUCTURED_AGENT_SESSION_DELETE_METHOD = defineLayoutWriteMethod({
  // Deletes the chat for good on this host: its records, journal and tabs; the agent's transcript stays.
  name: 'agentSession.delete',
  permission: 'workspace',
  share: 'not-shared',
  // Delete chat in an agent's Chats; phones gate on agent-session.delete.phone.v1.
  callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
  params: OptionsParams,
  handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.delete']> =>
    deleteChat(ctx, params.sessionId, 'owner')
})

export const BOT_CHAT_DELETE_METHOD = defineMethod({
  name: 'bots.chats.delete',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotChatDelete,
  handler: async (
    { botToken, chatId },
    context
  ): Promise<RpcResultByMethod['bots.chats.delete']> => {
    const callerSessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId
    const { runtime, pairedDeviceId } = context
    runtime.bots.assertEnabled()
    const caller = botOfToken(runtime, botToken, pairedDeviceId)
    if (
      !callerSessionId ||
      context.caller?.kind !== 'local-cli' ||
      context.plugin ||
      context.callerScope?.kind === 'bot-share' ||
      caller.kind !== 'bot' ||
      caller.bot.allowChatDeletion !== true
    ) {
      throw new InvalidArgumentError('Run this from a bot whose owner has allowed chat deletion.')
    }
    const id = chatId.startsWith(BOT_CHAT_ID_PREFIX)
      ? chatId.slice(BOT_CHAT_ID_PREFIX.length)
      : chatId
    const result = await deleteChat(context, id, {
      botId: caller.bot.id,
      botToken,
      callerSessionId
    })
    if (result.outcome !== 'deleted') {
      throw new InvalidArgumentError(
        'Only an inactive side chat of this bot with no outstanding work can be deleted.'
      )
    }
    return { chatId: id }
  }
})
