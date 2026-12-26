import {
  FleetComputerUseOfferParams,
  FleetHostRoleParams
} from '../../../../../shared/rpc-contract/orchestration/orchestration-fleet-dashboard-params'
import { defineOrchestrationMethod } from './access/orchestration-method-access'

/** Remote host vs fleet worker on the coordinator, and a worker host's computer-use offer. */
export const ORCHESTRATION_FLEET_HOST_ROLE_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.fleetHostUseAsWorker',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetHostRoleParams,
    handler: async (params, ctx) => {
      const { makeHostFleetWorker } =
        await import('../../../orchestration/fleet-dashboard/fleet-host-role')
      return makeHostFleetWorker(ctx.runtime, params, ctx)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.fleetHostStopWorker',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FleetHostRoleParams,
    handler: async (params, ctx) => {
      const { stopHostAsWorker } =
        await import('../../../orchestration/fleet-dashboard/fleet-host-role')
      return stopHostAsWorker(ctx.runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.fleetComputerUseOffer',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: FleetComputerUseOfferParams,
    handler: async (params, ctx) => {
      const { setComputerUseOffer } =
        await import('../../../orchestration/fleet-dashboard/fleet-computer-use-offer')
      return setComputerUseOffer(ctx.runtime, params, ctx)
    }
  })
]
