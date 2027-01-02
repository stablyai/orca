import { ResourceStatusParams } from '#shared/rpc-contract/accounts/accounts-params'
import { projectResourceEvidence } from '../../../rate-limits/resource-evidence-projection'
import { defineMethod, notShared } from '../core'

export const RESOURCE_METHODS = [
  defineMethod({
    name: 'resource.status',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: ResourceStatusParams,
    handler: async (params, { runtime }) => {
      const limits = runtime.parts.host.accounts.requireUsageRateLimits()
      const state = await (params.refresh ? limits.refreshIfStale() : limits.getState())
      return projectResourceEvidence(state, { queriedAtMs: Date.now() })
    }
  })
]
