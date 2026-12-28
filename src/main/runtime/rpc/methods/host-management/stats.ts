import { defineMethod } from '../../core'

export const STATS_METHODS = [
  defineMethod({
    name: 'stats.summary',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => {
      return runtime.parts.host.getStatsSummary() ?? {}
    }
  })
]
