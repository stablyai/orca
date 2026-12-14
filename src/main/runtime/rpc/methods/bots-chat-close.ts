// `bots.chats.close`: a bot or its owner closes one of the bot's finished chats from the CLI. The
// chat keeps its history, and `bots.chats.open` brings it back.
import type { Bot } from '../../../../shared/bot-types'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { botHomeOfSession } from '../../../../shared/bots/bot-home-of'
import { BotChatTarget } from '../../../../shared/rpc-contract/bots-params'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  closeStructuredAgentSessionChild,
  isHeldInChatTab
} from '../../agent-session/lifecycle/structured-agent-session-close'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { botChatMailReach } from './bots-chat-reach'
import { botChatTarget } from './bots-chat-target'

/** Why a chat can't be closed by hand, or null when it can: a Home or a group room's chat stays. */
function closeRefusal(bot: Bot, sessionId: string): string | null {
  const resolve = createChatOrcaSessionIdResolver(readAgentSessionRecordStore())
  if (botHomeOfSession(bot, sessionId, resolve) !== null) {
    return 'That is a Home Chat. `orca bot new-chat` starts a new one and keeps this one in history.'
  }
  if (isBotGroupMemberSession(sessionId) || isBotGroupMemberSession(resolve(sessionId))) {
    return 'That chat belongs to a group room, which still uses it.'
  }
  return null
}

/** Stops the chat once it is idle and not open in a tab; its open Runs go to the bot's Home. */
async function closeBotChat(runtime: OrcaRuntimeService, sessionId: string): Promise<void> {
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly || !isOrcaSessionId(sessionId)) {
    throw new InvalidArgumentError('Orca cannot close chats on this host right now.')
  }
  if (isHeldInChatTab(host.deps.store, sessionId, runtime)) {
    throw new InvalidArgumentError('That chat is open in a tab. Close its tab first.')
  }
  const outcome = await closeStructuredAgentSessionChild(sessionId, {
    runtime,
    admitClose: (work) => work.state === 'idle'
  })
  if (!outcome.stopped) {
    throw new InvalidArgumentError('That chat is still working. Try again once it is idle.')
  }
}

const BOT_CHATS_CLOSE_METHOD = defineMethod({
  name: 'bots.chats.close',
  ...notShared('workspace'),
  params: BotChatTarget,
  handler: async (params, context) => {
    const { bot, chatId, sessionId, title } = await botChatTarget(params, context)
    const refusal = closeRefusal(bot, sessionId)
    if (refusal) {
      throw new InvalidArgumentError(refusal)
    }
    const reach = await botChatMailReach(context.runtime, bot, chatId)
    if (reach.kind !== 'closed') {
      await closeBotChat(context.runtime, sessionId)
    }
    return { bot: bot.name, chatId, title, closed: true as const }
  }
})

export const BOT_CHAT_CLOSE_METHODS = [BOT_CHATS_CLOSE_METHOD]
