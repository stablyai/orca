import { defineMethod } from '../../core'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const STATS_METHODS = [
  defineMethod({
    name: 'stats.summary',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }): Promise<RpcResultByMethod['stats.summary']> => {
      return runtime.parts.host.getStatsSummary() ?? {}
    }
  })
]
