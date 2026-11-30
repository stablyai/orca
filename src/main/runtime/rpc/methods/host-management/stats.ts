import { defineMethod } from '../../core'
import { collectSystemStats } from '../../../../system-stats/system-stats'

export const STATS_METHODS = [
  defineMethod({
    name: 'stats.summary',
    permission: 'workspace',
    params: null,
    handler: async (_params, { runtime }) => {
      return runtime.getStatsSummary() ?? {}
    }
  }),
  defineMethod({
    name: 'stats.system',
    permission: 'workspace',
    params: null,
    handler: async () => collectSystemStats()
  })
]
