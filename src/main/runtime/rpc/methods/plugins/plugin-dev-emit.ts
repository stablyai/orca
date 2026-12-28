import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { defineMethod } from '../../core'
import {
  PluginDevEmitParams,
  PluginDevHookParams
} from '#shared/rpc-contract/plugins/plugins-params'
import { firePluginDevHook } from '../../../../plugins/hooks/plugin-dev-hook-fire'
import { emitPluginDevEvent } from '../../../../plugins/development/plugin-dev-event-emit'
import { requirePluginServiceReady } from './plugins'

export const PLUGIN_DEV_EMIT_METHODS = [
  defineMethod({
    // Why host-admin: it runs plugin code on the host, like plugins.invokeCommand.
    name: 'plugins.devEmit',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginDevEmitParams,
    handler: async (params): Promise<RpcResultByMethod['plugins.devEmit']> => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      return emitPluginDevEvent({
        service,
        target:
          params.pluginKey !== undefined
            ? { pluginKey: params.pluginKey }
            : { path: params.path ?? '' },
        event: params.event,
        payload: params.payload
      })
    }
  }),
  defineMethod({
    name: 'plugins.devHook',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginDevHookParams,
    handler: async (params): Promise<RpcResultByMethod['plugins.devHook']> => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      return firePluginDevHook({
        service,
        target:
          params.pluginKey !== undefined
            ? { pluginKey: params.pluginKey }
            : { path: params.path ?? '' },
        event: params.event,
        payload: params.payload
      })
    }
  })
]
