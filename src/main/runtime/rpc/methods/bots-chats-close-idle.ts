import { BotChatsCloseIdle } from '../../../../shared/rpc-contract/bots-params'
import { closeIdleBotChats } from '../../../bots/chats/bot-idle-chats-close'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { ownerOnly } from './bots-caller-gates'

/** Close idle chats on a bot's sidebar row; history stays. The Chats panel asks with `dryRun` first. */
export const BOT_CHATS_CLOSE_IDLE_METHOD = defineMethod({
  name: 'bots.chats.closeIdle',
  ...notShared('workspace'),
  params: BotChatsCloseIdle,
  handler: async (params, context) => {
    ownerOnly(context, "Only the owner closes a bot's idle chats, in Orca.")
    const { runtime } = context
    runtime.bots.assertEnabled()
    const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
    if (!bot) {
      throw new InvalidArgumentError('bot_not_found')
    }
    // The records live in the chat host, which opens lazily.
    await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
    return closeIdleBotChats(runtime, bot, params.dryRun ?? false)
  }
})
