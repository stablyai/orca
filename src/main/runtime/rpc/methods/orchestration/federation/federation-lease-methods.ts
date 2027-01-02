import { errorMessage } from '#shared/errors/error-message'
import { randomUUID } from 'node:crypto'
import type { FederationLeaseResolution } from '#shared/orchestration/federation/federation-lease-contract'
import {
  DispatchLeaseResolveParams,
  ServerLeaseConfirmLostParams,
  ServerLeaseListParams,
  ServerLeaseSetAwayParams
} from '#shared/rpc-contract/orchestration/orchestration-federation-lease-params'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { listActiveLeasedDispatches } from '../../../../orchestration/db/federation/leased-dispatch-facts'
import { countLiveServerTerminals } from '../../../../orchestration/federation/lease/paired-server-terminal-counts'
import { refuseWhenWorkerFleetOff } from '../../../../orchestration/federation/worker-fleet-switch'

export const ORCHESTRATION_FEDERATION_LEASE_METHODS = [
  // Every paired server with its lease, if this Orca has work there, and the leases on that work.
  defineOrchestrationMethod({
    name: 'orchestration.serverLeaseList',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ServerLeaseListParams,
    access: { kind: 'localOnly', targets: {} },
    handler: async (_params, { runtime }) => {
      const leases = runtime.parts.orchestration.getFederationLeases().list()
      const paired = await runtime.parts.orchestration
        .listOrchestrationWorkerServers()
        .catch(() => [])
      const byId = new Map(leases.servers.map((lease) => [lease.environmentId, lease]))
      const rows = [
        ...paired.map((server) => ({
          environmentId: server.environmentId,
          name: server.name,
          lease: byId.get(server.environmentId) ?? null
        })),
        ...leases.servers
          .filter((lease) => !paired.some((server) => server.environmentId === lease.environmentId))
          .map((lease) => ({
            environmentId: lease.environmentId,
            name: lease.environmentName ?? lease.environmentId,
            lease
          }))
      ]
      const workers = listActiveLeasedDispatches(runtime.parts.orchestration.getOrchestrationDb())
      // Unpaired, lost and away hosts are not dialled; their terminal count stays unknown.
      const terminals = await countLiveServerTerminals(
        (environmentId, method, params, timeoutMs) =>
          runtime.parts.orchestration.callOrchestrationWorkerServer(
            environmentId,
            method,
            params,
            timeoutMs
          ),
        paired
          .filter((server) => {
            const state = byId.get(server.environmentId)?.state
            return state !== 'lost' && state !== 'away'
          })
          .map((server) => server.environmentId)
      )
      const servers = rows.map((row) => {
        const workerCount = workers.filter((w) => w.environmentId === row.environmentId).length
        const terminalCount = terminals.get(row.environmentId) ?? null
        return {
          ...row,
          dispatchCount: leases.dispatches.filter((d) => d.environmentId === row.environmentId)
            .length,
          watched: row.lease?.watched === true || workerCount > 0 || (terminalCount ?? 0) > 0,
          workers: workerCount,
          terminals: terminalCount
        }
      })
      return { servers, dispatches: leases.dispatches }
    }
  }),
  // The user, or a controller that fenced the server, says it is gone; its work becomes lost.
  defineOrchestrationMethod({
    name: 'orchestration.serverLeaseConfirmLost',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ServerLeaseConfirmLostParams,
    access: { kind: 'localOnly', targets: {} },
    handler: async (params, { runtime }) => {
      refuseWhenWorkerFleetOff(runtime, 'Marking a host lost')
      const environmentId = await resolveEnvironmentId(runtime, params.server)
      const lease = runtime.parts.orchestration
        .getFederationLeases()
        .confirmServerLost(environmentId)
      if (!lease) {
        throw new OrchestrationError(
          'lease_not_found',
          `No work of this Orca runs on ${params.server}, so there is no lease to mark lost.`
        )
      }
      return { lease }
    }
  }),
  // The owner says a host may go away (laptop lid, planned downtime): its silence then means away.
  defineOrchestrationMethod({
    name: 'orchestration.serverLeaseSetAway',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ServerLeaseSetAwayParams,
    access: { kind: 'localOnly', targets: {} },
    handler: async (params, { runtime }) => {
      refuseWhenWorkerFleetOff(runtime, 'Marking a host away')
      const environmentId = await resolveEnvironmentId(runtime, params.server)
      return {
        lease: runtime.parts.orchestration
          .getFederationLeases()
          .setAwayExpected(environmentId, params.expected)
      }
    }
  }),
  // The owner removes a host from the fleet; refused while it still runs unsettled work.
  defineOrchestrationMethod({
    name: 'orchestration.serverLeaseLeave',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ServerLeaseConfirmLostParams,
    access: { kind: 'localOnly', targets: {} },
    handler: async (params, { runtime }) => {
      refuseWhenWorkerFleetOff(runtime, 'Removing a host from the fleet')
      const environmentId = await resolveEnvironmentId(runtime, params.server)
      try {
        return {
          lease: runtime.parts.orchestration.getFederationLeases().markServerLeft(environmentId)
        }
      } catch (error) {
        throw new OrchestrationError('server_has_work', errorMessage(error))
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.dispatchLeaseResolve',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: DispatchLeaseResolveParams,
    access: { kind: 'localOnly', targets: {} },
    handler: (params, { runtime }) => {
      refuseWhenWorkerFleetOff(runtime, 'Resolving a lost worker')
      const at = new Date().toISOString()
      let resolution: FederationLeaseResolution
      if (params.resolution === 'replaced') {
        if (!params.replacement) {
          throw new OrchestrationError('invalid_argument', 'Missing --replacement')
        }
        resolution = { kind: 'replaced', replacementDispatchId: params.replacement, at }
      } else if (params.resolution === 'moving') {
        resolution = { kind: 'moving', operationId: params.operation ?? randomUUID(), at }
      } else {
        resolution = { kind: params.resolution, at }
      }
      const leases = runtime.parts.orchestration.getFederationLeases()
      const resolved = leases.resolve(
        params.dispatch,
        resolution,
        params.resolution === 'moving' ? {} : { movingOperationId: params.operation }
      )
      return { resolved, lease: leases.getDispatchLease(params.dispatch) }
    }
  })
]

/** A paired server's id by name or id; one removed from this Orca keeps the id it was given. */
async function resolveEnvironmentId(
  runtime: {
    parts: {
      orchestration: Pick<
        OrcaRuntimeService['parts']['orchestration'],
        'resolveOrchestrationWorkerServer'
      >
    }
  },
  selector: string
): Promise<string> {
  const server = await runtime.parts.orchestration
    .resolveOrchestrationWorkerServer(selector)
    .catch(() => null)
  return server?.environmentId ?? selector
}
