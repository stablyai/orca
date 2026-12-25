import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import {
  PLUGIN_HOST_LIST_LIMIT,
  PLUGIN_HOST_NAME_MAX
} from '../../../../shared/plugins/workers/plugin-host-api-host-methods'
import { PLUGIN_HOST_ID_MAX_LENGTH } from '../../../../shared/plugins/workers/plugin-host-api-workspace-methods'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import type { PluginChatServices } from './plugin-chat-services'
import { createPluginCallRate } from './plugin-host-call-rate'
import { PluginHostCallError } from './plugin-host-call-scope'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import type { PluginHostServices } from './plugin-host-method-bindings'
import { pluginHostRenderer } from './plugin-host-runtime-call'

const api = PLUGIN_HOST_API
const admitOpen = createPluginCallRate(30)
const admitClose = createPluginCallRate(20)

function chatsOf(services: PluginHostServices): PluginChatServices {
  if (!services.chats) {
    throw new PluginHostCallError('unavailable', 'this Orca host has no chats')
  }
  return services.chats
}

export const PLUGIN_CHAT_AND_HOST_HANDLERS = {
  'chat.open': bind(api['chat.open'], async ({ chatId }, { pluginId, services, scope }) => {
    // Showing means Orca's window; headless serve has none.
    pluginHostRenderer(services)
    admitOpen(pluginId)
    return { shown: await chatsOf(services).open(chatId, scope) }
  }),
  'chat.close': bind(api['chat.close'], async ({ chatId }, { pluginId, services, scope }) => {
    admitClose(pluginId)
    await chatsOf(services).close(chatId, scope)
    return { closed: true as const }
  }),
  'host.list': bind(api['host.list'], async (_params, { services }) => {
    if (!services.listSshHosts) {
      throw new PluginHostCallError('unavailable', 'this Orca host cannot list SSH hosts')
    }
    const all = services.listSshHosts()
    const hosts = all
      .filter(({ id }) => id.length <= PLUGIN_HOST_ID_MAX_LENGTH)
      .slice(0, PLUGIN_HOST_LIST_LIMIT)
    return {
      hosts: hosts.map(({ id, name, connected }) => ({
        id,
        name: sliceAtCodeUnitLimit(name, PLUGIN_HOST_NAME_MAX),
        connected
      })),
      truncated: hosts.length < all.length
    }
  })
} satisfies Record<string, BoundPluginHostMethod>
