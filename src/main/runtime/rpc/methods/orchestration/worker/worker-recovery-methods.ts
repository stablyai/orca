import {
  WorkerCheckpointReadParams,
  WorkerCheckpointRecordParams,
  WorkerQuotaPoolReactivateParams,
  WorkerQuotaPoolsListParams
} from '#shared/rpc-contract/orchestration/orchestration-worker-recovery-params'
import { notShared } from '../../../core'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { ownerOnly } from '../../bots/access/caller-gates'

export const ORCHESTRATION_WORKER_RECOVERY_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.checkpointRecord',
    access: {
      kind: 'writes',
      targets: { taskId: 'task' }
    },
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerCheckpointRecordParams,
    handler: (params, { runtime }) => {
      const db = runtime.getOrchestrationDb()
      const checkpoint = db.workerCheckpoints.recordCheckpoint(params)
      return { checkpoint }
    }
  }),

  defineOrchestrationMethod({
    name: 'orchestration.checkpointRead',
    access: {
      kind: 'reads',
      targets: { task: 'task' }
    },
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerCheckpointReadParams,
    handler: (params, { runtime }) => {
      const db = runtime.getOrchestrationDb()
      const checkpoint = params.task
        ? db.workerCheckpoints.getLatestCheckpoint(params.task)
        : params.worktree
          ? db.workerCheckpoints.getLatestCheckpointForWorktree(params.worktree)
          : null
      const recovery = checkpoint
        ? db.workerRecoveries.getLatestForTask(checkpoint.taskId)
        : params.task
          ? db.workerRecoveries.getLatestForTask(params.task)
          : null
      return { checkpoint, recovery }
    }
  }),

  defineOrchestrationMethod({
    name: 'orchestration.quotaPoolsList',
    access: {
      kind: 'reads',
      targets: { task: 'task' },
      collection: true
    },
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerQuotaPoolsListParams,
    handler: (params, { runtime }) => {
      const db = runtime.getOrchestrationDb()
      const pools = db.workerQuotaPools.listPools(params.scopeId)
      const latestRecovery = params.task ? db.workerRecoveries.getLatestForTask(params.task) : null
      return { scopeId: params.scopeId, pools, latestRecovery }
    }
  }),

  defineOrchestrationMethod({
    name: 'orchestration.quotaPoolReactivate',
    access: {
      kind: 'localOnly',
      targets: {}
    },
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerQuotaPoolReactivateParams,
    handler: (params, ctx) => {
      ownerOnly(ctx, 'Only the owner can manually reactivate an exhausted quota pool.')
      const db = ctx.runtime.getOrchestrationDb()
      const pool = db.workerQuotaPools.reactivatePool(params.scopeId, params.poolId)
      return { pool }
    }
  })
]
