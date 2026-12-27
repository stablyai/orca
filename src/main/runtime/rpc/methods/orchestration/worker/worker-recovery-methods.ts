import {
  WorkerCheckpointReadParams,
  WorkerCheckpointRecordParams,
  WorkerQuotaPoolReactivateParams,
  WorkerQuotaPoolsListParams
} from '#shared/rpc-contract/orchestration/orchestration-worker-recovery-params'
import { InvalidArgumentError, notShared } from '../../../core'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { ownerConfigOrResetAllowed } from '../../bots/access/caller-gates'
import { normalizeCheckpointWorktreeId } from '../../../../orchestration/db/worker-recovery/worker-checkpoint-store'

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
      const task = db.tasks.getTask(params.taskId)
      if (!task) {
        throw new InvalidArgumentError(`Task ${params.taskId} not found.`)
      }
      const normalizedWorktree = normalizeCheckpointWorktreeId(params.worktreeId)
      if (params.dispatchId) {
        const dispatch = db.dispatches.getDispatchContextById(params.dispatchId)
        if (!dispatch || dispatch.task_id !== params.taskId) {
          throw new InvalidArgumentError(
            `Dispatch ${params.dispatchId} does not belong to Task ${params.taskId}.`
          )
        }
        const worker = db.workerDispatches.getWorkerDispatch(params.dispatchId)
        const dispatchWorktree = normalizeCheckpointWorktreeId(worker?.worktree_id)
        if (normalizedWorktree && dispatchWorktree && normalizedWorktree !== dispatchWorktree) {
          throw new InvalidArgumentError(
            `Worktree ${normalizedWorktree} does not match Dispatch ${params.dispatchId} (${dispatchWorktree}).`
          )
        }
      }
      const checkpoint = db.workerCheckpoints.recordCheckpoint({
        ...params,
        ...(normalizedWorktree !== undefined ? { worktreeId: normalizedWorktree } : {})
      })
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
      const normalizedWorktree = normalizeCheckpointWorktreeId(params.worktree)
      const checkpoint = params.task
        ? db.workerCheckpoints.getLatestCheckpoint(params.task)
        : normalizedWorktree
          ? db.workerCheckpoints.getLatestCheckpointForWorktree(normalizedWorktree)
          : null
      if (
        params.task &&
        normalizedWorktree &&
        checkpoint?.worktreeId &&
        checkpoint.worktreeId !== normalizedWorktree
      ) {
        throw new InvalidArgumentError(
          `Checkpoint for Task ${params.task} belongs to worktree ${checkpoint.worktreeId}, not ${normalizedWorktree}.`
        )
      }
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
      ownerConfigOrResetAllowed(
        ctx,
        'Only the owner can manually reactivate an exhausted quota pool.'
      )
      const db = ctx.runtime.getOrchestrationDb()
      const pool = db.workerQuotaPools.reactivatePool(params.scopeId, params.poolId)
      return { pool }
    }
  })
]
