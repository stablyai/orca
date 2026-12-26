// `orca bot tree`'s one read: bots, chats, workers and items on this host.
import { BotTreeRead } from '../../../../shared/rpc-contract/bots-tree-params'
import { botItemListScope } from '../../../bots/bot-item-access'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { readBotTree } from '../../../bots/bot-tree-read'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { itemsAccess } from './bots-items-caller'

export const BOT_TREE_METHOD = defineMethod({
  name: 'bots.tree',
  ...notShared('workspace'),
  params: BotTreeRead,
  handler: async (params, context) => {
    const { runtime } = context
    runtime.bots.assertEnabled()
    // A session id names a chat only on its own host, so a paired client's claim names none.
    const caller = context.pairedDeviceId === undefined ? params.callerSessionId : undefined
    const current = caller ? botOfSession(runtime.bots, caller) : null
    const roster = runtime.bots.list()
    const named = params.botId ? roster.find((bot) => bot.id === params.botId) : current
    if (!params.all && !named) {
      throw new InvalidArgumentError(
        params.botId
          ? 'bot_not_found'
          : 'Name the bot with --bot, pass --all, or run this from the bot’s chat.'
      )
    }
    return readBotTree(runtime, {
      ...params,
      bots: params.all ? roster : [named!],
      currentBotId: current?.id ?? null,
      itemScope: botItemListScope(itemsAccess(context))
    })
  }
})
