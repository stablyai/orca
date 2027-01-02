import {
  JoinedWorkerListParams,
  JoinedWorkerRemoveParams,
  WorkerJoinLeaveLocalParams,
  WorkerJoinLinkCreateParams,
  WorkerJoinLinkListParams,
  WorkerJoinLinkRevokeParams,
  WorkerJoinLocalParams
} from '#shared/orchestration/worker-join/worker-join-params'
import { WORKER_JOIN_METHODS } from '#shared/orchestration/worker-join/worker-join-methods'
import { defineOrchestrationMethod } from './access/orchestration-method-access'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { FleetActionContext } from '../../../orchestration/fleet-dashboard/fleet-owner-gate'

async function gate(runtime: OrcaRuntimeService): Promise<void> {
  const { refuseWhenWorkerFleetOff } =
    await import('../../../orchestration/federation/worker-fleet-switch')
  refuseWhenWorkerFleetOff(runtime, 'Worker join')
}

async function owner(ctx: FleetActionContext, what: string): Promise<void> {
  const { requireFleetOwner } =
    await import('../../../orchestration/fleet-dashboard/fleet-owner-gate')
  requireFleetOwner(ctx, what)
}

/** Joining hands this machine to a coordinator and drops every other pairing, so only someone at
 *  this machine (its CLI or its app) may do it; a paired phone, Orca or agent over a pairing may not. */
async function onThisMachine(ctx: FleetActionContext, what: string): Promise<void> {
  const kind = ctx.caller?.kind
  if (kind === 'local-cli' || kind === 'desktop') {
    return
  }
  const { OrchestrationError } = await import('../../../orchestration/orchestration-error')
  throw new OrchestrationError(
    'forbidden',
    `${what} is done on this machine (orca join / orca leave), not over a pairing. No effects were applied.`,
    { effectsApplied: false }
  )
}

/** Join links and joined workers on the coordinator: the owner's (app or phone), never an agent;
 *  plus `orca join` / `orca leave` on the worker machine itself. */
export const ORCHESTRATION_WORKER_JOIN_METHODS = [
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.linkCreate,
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: WorkerJoinLinkCreateParams,
    handler: async (params, ctx) => {
      await gate(ctx.runtime)
      await owner(ctx, 'Generating a worker join link')
      const [{ mintJoinLink }, { resolveCoordinatorJoinEndpoint }, pools] = await Promise.all([
        import('../../../orchestration/worker-join/join-link-store'),
        import('../../../orchestration/worker-join/coordinator-join-endpoint'),
        import('../../../orchestration/db/hosts/joinable-pool-store')
      ])
      const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
      if (params.pool !== undefined && !pools.getJoinablePool(db, params.pool)) {
        const { OrchestrationError } = await import('../../../orchestration/orchestration-error')
        throw new OrchestrationError(
          'join_pool_unknown',
          `No joinable pool named ${params.pool}. No effects were applied.`,
          {
            effectsApplied: false
          }
        )
      }
      const endpoint = await resolveCoordinatorJoinEndpoint(ctx.runtime)
      return mintJoinLink(db, { ...params, trust: params.trust ?? 'none' }, endpoint)
    }
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.linkList,
    access: { kind: 'reads', targets: {}, collection: true },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: WorkerJoinLinkListParams,
    handler: async (_params, { runtime }) => {
      await gate(runtime)
      const { listJoinLinks } = await import('../../../orchestration/worker-join/join-link-store')
      return { links: listJoinLinks(runtime.parts.orchestration.getOrchestrationDb()) }
    }
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.linkRevoke,
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: WorkerJoinLinkRevokeParams,
    handler: async (params, ctx) => {
      // Revoking only takes access away, so it answers even while the fleet is off.
      await owner(ctx, 'Revoking a worker join link')
      const { revokeJoinLink } = await import('../../../orchestration/worker-join/join-link-store')
      return {
        revoked: revokeJoinLink(ctx.runtime.parts.orchestration.getOrchestrationDb(), params.id)
      }
    }
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.workerList,
    access: { kind: 'reads', targets: {}, collection: true },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: JoinedWorkerListParams,
    handler: async (_params, ctx) => {
      const { runtime } = ctx
      await gate(runtime)
      const [{ listJoinedWorkers }, { coordinatorWorkerTunnels }, { isPersonCaller }] =
        await Promise.all([
          import('../../../orchestration/worker-join/joined-worker-store'),
          import('../../../orchestration/worker-join/coordinator-worker-tunnels-instance'),
          import('./access/worker-approval-access')
        ])
      const tunnels = coordinatorWorkerTunnels()
      // The installation id is what a join claims; only the owner sees it.
      const showInstallation = isPersonCaller(ctx)
      return {
        workers: listJoinedWorkers(runtime.parts.orchestration.getOrchestrationDb()).map(
          ({ tunnelId, ...worker }) => ({
            ...worker,
            installationId: showInstallation ? worker.installationId : '',
            connected: tunnels?.isConnected(tunnelId) ?? false
          })
        )
      }
    }
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.workerRemove,
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: JoinedWorkerRemoveParams,
    handler: async (params, ctx) => {
      await owner(ctx, 'Removing a joined worker')
      const { removeJoinedWorker } =
        await import('../../../orchestration/worker-join/joined-worker-removal')
      return removeJoinedWorker(ctx.runtime, params, ctx)
    }
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.localJoin,
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerJoinLocalParams,
    handler: async (params, ctx) => {
      await gate(ctx.runtime)
      await onThisMachine(ctx, 'Joining a coordinator')
      const { joinWithLink } = await import('../../../orchestration/worker-join/worker-join-wiring')
      return joinWithLink(params.link)
    }
  }),
  defineOrchestrationMethod({
    name: WORKER_JOIN_METHODS.localLeave,
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerJoinLeaveLocalParams,
    handler: async (_params, ctx) => {
      await onThisMachine(ctx, 'Leaving the coordinator')
      const { leaveCoordinator } =
        await import('../../../orchestration/worker-join/worker-join-wiring')
      return leaveCoordinator()
    }
  })
]
