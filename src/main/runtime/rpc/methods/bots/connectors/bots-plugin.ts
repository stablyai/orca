import { botPluginAccounts } from '#shared/bot-types'
import { BotPluginDisconnect } from '#shared/rpc-contract/bots-connector-setup-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { defineMethod } from '../../../core'

export const BOT_PLUGIN_METHODS = [
  defineMethod({
    name: 'bots.plugin.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotPluginDisconnect,
    handler: async (
      { botId, accountId },
      { runtime }
    ): Promise<RpcResultByMethod['bots.plugin.disconnect']> => {
      await runtime.parts.bots.chatAppHostLifecycle?.disconnect(botId, accountId)
      // Its people go with it. Here too, for an account whose login is gone already.
      await runtime.parts.bots.records.update(botId, (bot) => ({
        pluginAccounts: botPluginAccounts(bot).filter(({ id }) => id !== accountId)
      }))
      return { ok: true, value: undefined }
    }
  })
]
