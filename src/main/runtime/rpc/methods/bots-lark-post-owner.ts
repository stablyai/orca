// `bots.lark.postOwner`: a bot's own proactive message to its paired owner's Feishu/Lark DM.
import type { LarkOwnerDmPostResult } from '../../../../shared/connector-bot-lark-contract'
import { BotLarkPostOwner } from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { defineMethod, InvalidArgumentError } from '../core'

export const BOT_LARK_POST_OWNER_METHODS = [
  defineMethod({
    name: 'bots.lark.postOwner',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLarkPostOwner,
    handler: async ({ callerSessionId, text, to, appId }, ctx): Promise<LarkOwnerDmPostResult> => {
      const { runtime, pairedDeviceId } = ctx
      runtime.bots.assertEnabled()
      // A session id names a chat only on its own host.
      const bot = pairedDeviceId === undefined ? botOfSession(runtime.bots, callerSessionId) : null
      if (!bot) {
        throw new InvalidArgumentError("Run this from a bot's chat.")
      }
      const host = runtime.larkHost
      if (!host) {
        throw new InvalidArgumentError("Feishu/Lark isn't on for this computer.")
      }
      return host.postToBotOwner({
        botId: bot.id,
        text,
        ...(to ? { to } : {}),
        ...(appId ? { appId } : {})
      })
    }
  })
]
