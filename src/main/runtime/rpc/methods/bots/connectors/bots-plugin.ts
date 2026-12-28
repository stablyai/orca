import { botPluginAccounts } from '#shared/bot-types'
import {
  BotPluginDisconnect,
  BotPluginPeople
} from '#shared/rpc-contract/bots-connector-setup-params'
import type { ConnectorTelegramPeopleResult } from '#shared/connector-bot-telegram-contract'
import { defineMethod } from '../../../core'

export const BOT_PLUGIN_METHODS = [
  defineMethod({
    name: 'bots.plugin.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotPluginDisconnect,
    handler: async ({ botId, accountId }, { runtime }) => {
      await runtime.parts.bots.chatAppHostLifecycle?.disconnect(botId, accountId)
      // Its people go with it. Here too, for an account whose login is gone already.
      await runtime.bots.update(botId, (bot) => ({
        pluginAccounts: botPluginAccounts(bot).filter(({ id }) => id !== accountId)
      }))
    }
  }),
  defineMethod({
    name: 'bots.plugin.people',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: BotPluginPeople,
    handler: async ({ botId, accountId, query }, { runtime }) => {
      const met = (await runtime.parts.bots.chatAppHostLifecycle?.people(botId, accountId)) ?? []
      const wanted = query.trim().toLowerCase()
      const value: ConnectorTelegramPeopleResult = {
        people: met
          .map(({ id, name, bot }) => ({
            userId: id,
            name: name || id,
            ...(bot ? { app: true as const } : {})
          }))
          .filter((person) =>
            [person.name, person.userId].some((text) => text.toLowerCase().includes(wanted))
          )
      }
      return { ok: true as const, value }
    }
  })
]
