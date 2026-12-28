// Each host's chat apps of plugins and their accounts, read on demand and shared across connector surfaces.
import { useEffect } from 'react'
import type { BotPluginAccount } from '#shared/bot-types'
import type {
  ConnectorPluginApp,
  ConnectorPluginState
} from '#shared/connector-bot-plugin-contract'
import { pluginIdPart } from '#shared/connectors/plugin-chat-accounts'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { botPluginCalls } from './bot-connector-host-calls'
import { createConnectorHostState } from './connector-host-state'

/** `off`: switched off, or a host that does not know chat apps of plugins. */
export type BotPluginView =
  | { status: 'loading' | 'off' }
  | ({ status: 'ready' } & ConnectorPluginState)

const plugins = createConnectorHostState<BotPluginView>({
  loading: { status: 'loading' },
  ask: async (hostId) => {
    const result = await botPluginCalls(hostId).state()
    return result.ok ? { status: 'ready', ...result.value } : { status: 'off' }
  },
  shape: (view) => (view.status === 'ready' ? JSON.stringify(view) : null),
  returnUrl: () => null,
  followBotsSettings: (view) => view.status === 'ready'
})

export const refreshBotPlugins = plugins.refresh

/** Also follows a plugin that is turned on, off or updated; one on another computer shows with the
 *  next click. */
export function useBotPlugins(hostId: ExecutionHostId): BotPluginView {
  const view = plugins.useView(hostId)
  const follows = view.status === 'ready' && hostId === LOCAL_EXECUTION_HOST_ID
  useEffect(
    () =>
      follows
        ? window.api.plugins.onChanged(() => void refreshBotPlugins(LOCAL_EXECUTION_HOST_ID))
        : undefined,
    [follows]
  )
  return view
}

export const isAccountOfPluginApp = (
  { id }: Pick<BotPluginAccount, 'id'>,
  app: Pick<ConnectorPluginApp, 'pluginKey' | 'app'>
): boolean => id.startsWith([app.pluginKey, app.app, ''].map(pluginIdPart).join('/'))
