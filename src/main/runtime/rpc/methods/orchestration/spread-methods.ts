import { SpreadPlanParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-spread-params'
import { defineOrchestrationMethod } from './access/orchestration-method-access'

export const ORCHESTRATION_SPREAD_METHODS = [
  defineOrchestrationMethod({
    // A read: it sweeps the fleet and plans; the starts are ordinary worker-starts.
    name: 'orchestration.spreadPlan',
    access: { kind: 'reads', targets: {}, collection: true },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SpreadPlanParams,
    handler: async (params, { runtime }) => {
      const { buildSpreadPlan } = await import('../../../orchestration/hosts/spread-plan-sweep')
      return buildSpreadPlan(runtime, params)
    }
  })
]
