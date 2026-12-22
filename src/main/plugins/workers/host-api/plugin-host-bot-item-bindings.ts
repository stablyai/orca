import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import { pluginHostRenderer as renderer } from './plugin-host-runtime-call'

const api = PLUGIN_HOST_API

export const PLUGIN_BOT_ITEM_ACTION_HANDLERS = {
  'botItem.open': bind(api['botItem.open'], async (params, { services, scope }) => {
    scope.assertActive()
    await renderer(services).openBotItem(params, scope.signal)
    return { opened: true as const }
  })
} satisfies Record<string, BoundPluginHostMethod>
