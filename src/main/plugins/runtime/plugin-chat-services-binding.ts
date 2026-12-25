import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { PluginChatServices } from '../workers/host-api/plugin-chat-services'

/** Loaded on first use: startup binds the plugin host before any plugin runs. */
export function pluginChatServices(runtime: OrcaRuntimeService): PluginChatServices {
  return {
    open: async (chatId, scope) =>
      (await import('./plugin-chat-open')).openChatForPlugin(runtime, chatId, scope),
    close: async (chatId, scope) =>
      (await import('./plugin-chat-close')).closeChatForPlugin(runtime, chatId, scope)
  }
}
