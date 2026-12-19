import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { defineMethod, notShared } from '../../core'
import { listIdlePluginsForRpc } from './plugin-rpc-slots'

/** Lightweight `plugins.list` group registered ahead of `plugins.*` so disabled/idle listings avoid loading plugin RPC modules. */
export const PLUGIN_LIST_METHODS = [
  defineMethod({
    name: 'plugins.list',
    ...notShared('workspace'),
    // Plugins and their workers run on the desktop, so a phone asks the desktop it relays through.
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: null,
    handler: async (): Promise<RpcResultByMethod['plugins.list']> => {
      const idle = await listIdlePluginsForRpc()
      if (idle !== null) {
        return idle
      }
      const { listPluginsForRpc } = await import('./plugins')
      return listPluginsForRpc()
    }
  })
]
