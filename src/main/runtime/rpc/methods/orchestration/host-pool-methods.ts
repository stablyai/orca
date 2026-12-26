import {
  PoolListParams,
  PoolRemoveParams,
  PoolSetParams
} from '../../../../../shared/rpc-contract/orchestration/orchestration-host-pool-params'
import { defineOrchestrationMethod } from './access/orchestration-method-access'

export const ORCHESTRATION_HOST_POOL_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.poolSet',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: PoolSetParams,
    handler: async (params, ctx) => {
      const { setHostPool } = await import('../../../orchestration/hosts/pools/host-pool-admin')
      return setHostPool(ctx.runtime, params, ctx)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.poolList',
    access: { kind: 'reads', targets: {}, collection: true },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PoolListParams,
    handler: async (params, { runtime }) => {
      const { listHostPoolStatus } =
        await import('../../../orchestration/hosts/pools/host-pool-admin')
      return listHostPoolStatus(runtime, params.pool)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.poolRemove',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PoolRemoveParams,
    handler: async (params, ctx) => {
      const { removeHostPool } = await import('../../../orchestration/hosts/pools/host-pool-admin')
      return removeHostPool(ctx.runtime, params, ctx)
    }
  })
]
