import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import {
  CapacitySetParams,
  CapacityShowParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-capacity-params'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { readWorkerCapacityUse } from '../../../../orchestration/db/worker-dispatch/worker-capacity-admission'
import { buildWorkerCapacityRequest } from '../../../../orchestration/workers/capacity/worker-capacity-request'

/** The limits this host keeps and the live workers they count, overall and in `repo`. */
function capacityReceipt(runtime: OrcaRuntimeService, repoId: string | null) {
  const limits = runtime.getOrchestrationWorkerCapacity() ?? { maxLive: null, perRepo: {} }
  const db = runtime.getOrchestrationDb()
  const use = readWorkerCapacityUse(db, buildWorkerCapacityRequest(runtime, db, limits, repoId))
  return { ...use, perRepo: limits.perRepo }
}

export const ORCHESTRATION_WORKER_CAPACITY_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.capacityShow',
    access: { kind: 'localOnly', targets: {} },
    share: 'not-shared',
    permission: 'workspace',
    params: CapacityShowParams,
    handler: async (params, { runtime }) =>
      capacityReceipt(runtime, params.repo ? (await runtime.showRepo(params.repo)).id : null)
  }),
  defineOrchestrationMethod({
    name: 'orchestration.capacitySet',
    access: { kind: 'localOnly', targets: {} },
    share: 'not-shared',
    // A host setting: a paired client holds it, as it does for the rest of this host's settings.
    permission: 'settings-write',
    params: CapacitySetParams,
    handler: async (params, { runtime }) => {
      // Resolved first, so an unknown repo leaves the limits unchanged.
      const repoId = params.repo ? (await runtime.showRepo(params.repo)).id : undefined
      runtime.setOrchestrationWorkerCapacity({ repoId, max: params.max })
      return capacityReceipt(runtime, repoId ?? null)
    }
  })
]
