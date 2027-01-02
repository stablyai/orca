// Each host's chat apps of plugins and their accounts, read on demand and shared across connector surfaces.
import type { BotPluginAccount } from '#shared/bot-types'
import {
  BOT_PLUGIN_OFF,
  type ConnectorPluginApp,
  type ConnectorPluginState
} from '#shared/connector-bot-plugin-contract'
import { pluginIdPart } from '#shared/connectors/plugin-chat-accounts'
import { botPluginCalls } from './bot-connector-host-calls'
import { createConnectorHostState } from './bots/connectors/connector-host-state'

/** `failed`: asked again when the assistants change, as the host may be back. */
export type BotPluginView =
  | { status: 'loading' | 'off' | 'failed' }
  | ({ status: 'ready' } & ConnectorPluginState)

const plugins = createConnectorHostState<BotPluginView>({
  loading: { status: 'loading' },
  ask: async (hostId) => {
    try {
      const result = await botPluginCalls(hostId).state()
      return result.ok
        ? { status: 'ready', ...result.value }
        : { status: result.error === BOT_PLUGIN_OFF ? 'off' : 'failed' }
    } catch {
      return { status: 'failed' }
    }
  },
  shape: (view) => (view.status === 'ready' ? JSON.stringify(view) : null),
  returnUrl: () => null,
  followBotsSettings: ({ status }) => status === 'ready' || status === 'failed'
})

export const refreshBotPlugins = plugins.refresh
export const useBotPlugins = plugins.useView

export const isAccountOfPluginApp = (
  { id }: Pick<BotPluginAccount, 'id'>,
  app: Pick<ConnectorPluginApp, 'pluginKey' | 'app'>
): boolean => id.startsWith([app.pluginKey, app.app, ''].map(pluginIdPart).join('/'))
