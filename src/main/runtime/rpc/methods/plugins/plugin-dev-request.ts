import { defineMethod } from '../../core'
import {
  PluginDevRequestParams,
  PluginRequestParams
} from '../../../../../shared/rpc-contract/plugins/plugins-params'
import {
  parseCliRequestInput,
  requestPluginPanelHandler
} from '../../../../plugins/development/plugin-dev-panel-request'
import { requirePluginServiceReady } from './plugins'

export const PLUGIN_DEV_REQUEST_METHODS = [
  defineMethod({
    // Why host-admin: it runs plugin code on the host, like plugins.devEmit.
    name: 'plugins.devRequest',
    permission: 'host-admin',
    share: 'not-shared',
    params: PluginDevRequestParams,
    handler: async (params, ctx) => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      return requestPluginPanelHandler({
        service,
        target: {
          dev:
            params.pluginKey !== undefined
              ? { pluginKey: params.pluginKey }
              : { path: params.path ?? '' }
        },
        name: params.name,
        input: params.input,
        panel: params.panel,
        timeoutMs: params.timeoutMs,
        signal: ctx.signal
      })
    }
  }),
  defineMethod({
    // Why host-admin: like plugins.invokeCommand, it runs an installed plugin's code on the host.
    name: 'plugins.request',
    permission: 'host-admin',
    share: 'not-shared',
    params: PluginRequestParams,
    handler: async (params, ctx) => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      return requestPluginPanelHandler({
        service,
        target: { installed: params.pluginKey },
        name: params.name,
        input: parseCliRequestInput(params.inputJson),
        timeoutMs: params.timeoutMs,
        signal: ctx.signal
      })
    }
  })
]
