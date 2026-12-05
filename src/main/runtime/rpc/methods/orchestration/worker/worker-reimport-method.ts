import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { WorkerReimportParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { reimportRemoteWorkerQueue } from '../../../../orchestration/federation/remote-owned/remote-owned-reimport'

/** Runs here, never on the worker's server: the queue position it moves is this Orca's own. */
export const ORCHESTRATION_WORKER_REIMPORT_METHOD = defineOrchestrationMethod({
  name: 'orchestration.workerReimport',
  access: { kind: 'localOnly', targets: {} },
  permission: 'workspace',
  share: 'not-shared',
  params: WorkerReimportParams,
  handler: async (params, { runtime }) => await reimportRemoteWorkerQueue(runtime, params)
})
