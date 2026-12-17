import { PLUGIN_BOT_ACTIONS_API } from '../../../../shared/plugins/workers/plugin-host-api-bot-methods'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import { pluginHostRenderer as renderer } from './plugin-host-runtime-call'

export const PLUGIN_BOT_ACTION_HANDLERS = {
  'bot.open': bind(PLUGIN_BOT_ACTIONS_API['bot.open'], async ({ botId, hostId }, ctx) => {
    // The bot catalog lives in Orca's window, which also opens a bot from a sidebar click.
    ctx.scope.assertActive()
    await renderer(ctx.services).openBot(botId, hostId, ctx.scope)
    return { opened: true as const }
  })
} satisfies Record<string, BoundPluginHostMethod>
