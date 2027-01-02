import {
  FleetEventsParams,
  FleetHistoryParams,
  FleetHostAwayParams,
  FleetHostDrainParams,
  FleetHostMemoryParams,
  FleetHostReclaimApplyParams,
  FleetHostReclaimScanParams,
  FleetHostResourceHistoryParams,
  FleetHostUndrainParams,
  FleetPoolSuspendIdleParams,
  FleetRefreshParams,
  FleetSnapshotParams,
  FleetSubscribeParams,
  FleetWorkerContinueOnParams,
  FleetWorkerMoveCancelParams,
  FleetWorkerMoveParams
} from '#shared/rpc-contract/orchestration/orchestration-fleet-dashboard-params'
import {
  defineOrchestrationMethod,
  defineOrchestrationStreamingMethod
} from './access/orchestration-method-access'
import { streamUntilClosed } from './orchestration-stream-until-closed'
import type { OrcaRuntimeService } from '../../../orca-runtime'

const FLEET_EVENTS_DEFAULT = 50

async function requireFleetOn(runtime: OrcaRuntimeService): Promise<void> {
  const { requireFleetDashboardOn } =
    await import('../../../orchestration/fleet-dashboard/fleet-owner-gate')
  requireFleetDashboardOn(runtime)
}

/** The Fleet dashboard: reads from stored state only (no host is asked), and owner-only actions. */
export const ORCHESTRATION_FLEET_DASHBOARD_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.fleetSnapshot',
    access: { kind: 'reads', targets: {}, collection: true },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetSnapshotParams,
    handler: async (_params, { runtime }) => {
      await requireFleetOn(runtime)
      const { readFleetSnapshot } =
        await import('../../../orchestration/fleet-dashboard/fleet-snapshot')
      return readFleetSnapshot(runtime)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.fleetEvents',
    access: { kind: 'reads', targets: {}, collection: true },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetEventsParams,
    handler: async (params, { runtime }) => {
      await requireFleetOn(runtime)
      const { listFleetEvents } = await import('../../../orchestration/db/fleet/fleet-event-store')
      return {
        events: listFleetEvents(runtime.parts.orchestration.getOrchestrationDb(), {
          limit: params.limit ?? FLEET_EVENTS_DEFAULT,
          ...(params.before !== undefined ? { before: params.before } : {}),
          ...(params.environmentId !== undefined ? { environmentId: params.environmentId } : {})
        })
      }
    }
  }),
  // Finished work and pod changes from this coordinator's own database (no host is asked).
  defineOrchestrationMethod({
    name: 'orchestration.fleetHistory',
    access: { kind: 'reads', targets: {}, collection: true },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetHistoryParams,
    handler: async (params, { runtime }) => {
      await requireFleetOn(runtime)
      const { readFleetHistory } =
        await import('../../../orchestration/fleet-dashboard/fleet-history')
      return readFleetHistory(runtime, params)
    }
  }),
  defineOrchestrationStreamingMethod({
    name: 'orchestration.fleetSubscribe',
    access: { kind: 'reads', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetSubscribeParams,
    handler: async ({ after }, context, emit) => {
      await requireFleetOn(context.runtime)
      const { subscribeFleetStream } =
        await import('../../../orchestration/fleet-dashboard/fleet-stream')
      return streamUntilClosed(
        'fleet',
        context,
        () => emit({ type: 'end' }),
        () =>
          subscribeFleetStream(
            context.runtime.parts.orchestration.getOrchestrationDb(),
            emit,
            after,
            context.runtime
          )
      )
    }
  }),
  // The one path that asks hosts: facts for every host now, at most once per window.
  defineOrchestrationMethod({
    name: 'orchestration.fleetRefresh',
    access: { kind: 'reads', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetRefreshParams,
    handler: async (_params, { runtime }) => {
      await requireFleetOn(runtime)
      const { refreshFleetFacts } =
        await import('../../../orchestration/fleet-dashboard/fleet-refresh')
      return refreshFleetFacts(runtime)
    }
  }),
  // Asks one host when a person opens its usage; nothing polls it in the background.
  defineOrchestrationMethod({
    name: 'orchestration.fleetHostMemory',
    access: { kind: 'reads', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetHostMemoryParams,
    handler: async (params, { runtime }) => {
      await requireFleetOn(runtime)
      const { readFleetHostMemory } =
        await import('../../../orchestration/fleet-dashboard/fleet-host-memory')
      return readFleetHostMemory(runtime, params)
    }
  }),
  // From the coordinator's own samples (no host is asked).
  defineOrchestrationMethod({
    name: 'orchestration.fleetHostResourceHistory',
    access: { kind: 'reads', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetHostResourceHistoryParams,
    handler: async (params, { runtime }) => {
      await requireFleetOn(runtime)
      const [{ fleetHostId }, { readFleetHostResourceHistory }] = await Promise.all([
        import('../../../orchestration/fleet-dashboard/fleet-owner-gate'),
        import('../../../orchestration/fleet-dashboard/fleet-host-resource-history')
      ])
      return readFleetHostResourceHistory(await fleetHostId(runtime, params.host))
    }
  }),
  // Free up space on one host: scanned there when a person opens it, applied one candidate at a time.
  defineOrchestrationMethod({
    name: 'orchestration.fleetHostReclaimScan',
    access: { kind: 'reads', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetHostReclaimScanParams,
    handler: async (params, { runtime }) => {
      await requireFleetOn(runtime)
      const { scanFleetHostReclaim } =
        await import('../../../orchestration/fleet-dashboard/fleet-host-reclaim')
      return scanFleetHostReclaim(runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.fleetHostReclaimApply',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetHostReclaimApplyParams,
    handler: async (params, ctx) => {
      await requireFleetOn(ctx.runtime)
      const { requireFleetOwner } =
        await import('../../../orchestration/fleet-dashboard/fleet-owner-gate')
      requireFleetOwner(ctx, 'Freeing up space on a host')
      const { applyFleetHostReclaim } =
        await import('../../../orchestration/fleet-dashboard/fleet-host-reclaim')
      return applyFleetHostReclaim(ctx, params)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.fleetHostDrain',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetHostDrainParams,
    handler: async (params, ctx) => {
      await requireFleetOn(ctx.runtime)
      const { drainHost } = await import('../../../orchestration/fleet-dashboard/fleet-host-drain')
      return drainHost(ctx.runtime, params, ctx)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.fleetHostUndrain',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetHostUndrainParams,
    handler: async (params, ctx) => {
      // Undrain only lifts a restriction: it answers even while Fleet is off.
      const { undrainHost } =
        await import('../../../orchestration/fleet-dashboard/fleet-host-drain')
      return undrainHost(ctx.runtime, params, ctx)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.fleetHostAway',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetHostAwayParams,
    handler: async (params, ctx) => {
      await requireFleetOn(ctx.runtime)
      const { setFleetHostAway } =
        await import('../../../orchestration/fleet-dashboard/fleet-host-actions')
      return setFleetHostAway(ctx.runtime, params, ctx)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.fleetWorkerMove',
    access: { kind: 'localOnly', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetWorkerMoveParams,
    handler: async (params, ctx) => {
      await requireFleetOn(ctx.runtime)
      const { moveFleetWorker } =
        await import('../../../orchestration/fleet-dashboard/fleet-host-actions')
      return moveFleetWorker(ctx, params)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.fleetWorkerMoveCancel',
    access: { kind: 'localOnly', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetWorkerMoveCancelParams,
    handler: async (params, ctx) => {
      await requireFleetOn(ctx.runtime)
      const { cancelFleetWorkerMove } =
        await import('../../../orchestration/fleet-dashboard/fleet-host-actions')
      return cancelFleetWorkerMove(ctx, params)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.fleetWorkerContinueOn',
    access: { kind: 'localOnly', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetWorkerContinueOnParams,
    handler: async (params, ctx) => {
      await requireFleetOn(ctx.runtime)
      const { continueFleetWorkerOn } =
        await import('../../../orchestration/fleet-dashboard/fleet-host-actions')
      return continueFleetWorkerOn(ctx, params)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.fleetPoolSuspendIdle',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetPoolSuspendIdleParams,
    handler: async (params, ctx) => {
      await requireFleetOn(ctx.runtime)
      const { suspendIdlePoolMembers } =
        await import('../../../orchestration/fleet-dashboard/fleet-pool-suspend-idle')
      return suspendIdlePoolMembers(ctx.runtime, params, ctx)
    }
  })
]
