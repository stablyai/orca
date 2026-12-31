import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { defineMethod } from '../../core'
import { PluginDevRequestParams } from '../../../../../shared/rpc-contract/plugins/plugins-params'
import { requestPluginDevPanelHandler } from '../../../../plugins/development/plugin-dev-panel-request'
import { requirePluginServiceReady } from './plugins'

export const PLUGIN_DEV_REQUEST_METHODS = [
  defineMethod({
    // Why host-admin: it runs plugin code on the host, like plugins.devEmit.
    name: 'plugins.devRequest',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginDevRequestParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['plugins.devRequest']> => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      return requestPluginDevPanelHandler({
        service,
        target:
          params.pluginKey !== undefined
            ? { pluginKey: params.pluginKey }
            : { path: params.path ?? '' },
        name: params.name,
        input: params.input,
        panel: params.panel,
        timeoutMs: params.timeoutMs,
        signal: ctx.signal
      })
    }
  })
]
