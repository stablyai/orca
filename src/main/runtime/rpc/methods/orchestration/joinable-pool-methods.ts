import {
  JoinablePoolCreateParams,
  JoinablePoolInstallCommandParams,
  JoinablePoolListParams,
  JoinablePoolNameParams,
  JoinablePoolUpdateParams,
  PoolManagerSyncParamsSchema,
  WorkerChartSetParams,
  WorkerImageGetParams,
  WorkerImageSetParams
} from '../../../../../shared/orchestration/worker-join/worker-join-params'
import { WORKER_JOIN_METHODS } from '../../../../../shared/orchestration/worker-join/worker-join-methods'
import { defineOrchestrationMethod } from './access/orchestration-method-access'

const admin = () => import('../../../orchestration/worker-join/joinable-pool-admin')
const edit = () => import('../../../orchestration/worker-join/joinable-pool-edit')

export const ORCHESTRATION_JOINABLE_POOL_METHODS = [
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.poolUpdate,
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: JoinablePoolUpdateParams,
    handler: async (params, ctx) =>
      (await edit()).updateJoinablePoolAsOwner(ctx.runtime, params.pool, ctx)
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.poolUpgradeCommand,
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: JoinablePoolNameParams,
    handler: async (params, ctx) =>
      (await edit()).joinablePoolUpgradeCommandAsOwner(ctx.runtime, params.pool, ctx)
  }),
  // Runs on the pool's manager, called by the coordinator it joined (its only paired device).
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.managerSync,
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PoolManagerSyncParamsSchema,
    handler: async (params, ctx) => {
      if (ctx.orchestrationCaller) {
        throw new Error('Only the coordinator syncs its pool manager.')
      }
      const { syncPoolManager } =
        await import('../../../orchestration/worker-join/pool-manager/pool-manager-sync')
      return syncPoolManager(params)
    }
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.poolCreate,
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: JoinablePoolCreateParams,
    handler: async (params, ctx) =>
      (await admin()).createJoinablePoolAsOwner(ctx.runtime, params.pool, ctx)
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.poolList,
    access: { kind: 'reads', targets: {}, collection: true },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: JoinablePoolListParams,
    handler: async (_params, { runtime }) => (await admin()).listJoinablePoolDetails(runtime)
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.poolDelete,
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: JoinablePoolNameParams,
    handler: async (params, ctx) =>
      (await admin()).deleteJoinablePoolAsOwner(ctx.runtime, params.pool, ctx)
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.poolBundle,
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: JoinablePoolNameParams,
    handler: async (params, ctx) =>
      (await admin()).joinablePoolBundleAsOwner(ctx.runtime, params.pool, ctx)
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.workerImageGet,
    access: { kind: 'reads', targets: {}, collection: true },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerImageGetParams,
    handler: async (_params, { runtime }) => (await admin()).workerImageStatus(runtime)
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.workerImageSet,
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerImageSetParams,
    handler: async (params, ctx) => (await admin()).setWorkerImageAsOwner(ctx.runtime, params, ctx)
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.workerChartSet,
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerChartSetParams,
    handler: async (params, ctx) => (await admin()).setWorkerChartAsOwner(ctx.runtime, params, ctx)
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.poolInstallCommand,
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: JoinablePoolInstallCommandParams,
    handler: async (params, ctx) =>
      (await admin()).joinablePoolInstallCommandAsOwner(
        ctx.runtime,
        params.pool,
        ctx,
        params.preview === true
      )
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.poolValues,
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: JoinablePoolNameParams,
    handler: async (params, ctx) =>
      (await admin()).joinablePoolValuesAsOwner(ctx.runtime, params.pool, ctx)
  })
]
