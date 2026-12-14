import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { getOptionalStringFlag, getRequiredStringFlag } from '../../arguments/flags'
import type {
  FederationDispatchLease,
  FederationServerLease
} from '../../../shared/orchestration/federation/federation-lease-contract'

type ServerLeaseListResult = {
  servers: {
    environmentId: string
    name: string
    lease: FederationServerLease | null
    dispatchCount: number
    /** Absent from runtimes that predate the work counts. */
    watched?: boolean
    workers?: number
    /** Null when the server did not answer. */
    terminals?: number | null
  }[]
  dispatches: FederationDispatchLease[]
}

function workLine(server: ServerLeaseListResult['servers'][number]): string {
  if (server.workers === undefined) {
    return ''
  }
  const terminals = server.terminals ?? 'unknown'
  return `, workers ${server.workers}, terminals ${terminals}`
}

function serverLine(server: ServerLeaseListResult['servers'][number]): string {
  const lease = server.lease
  const work = workLine(server)
  if (!lease) {
    return server.watched
      ? `${server.name} (${server.environmentId}) watched: live terminals of any client run there${work}`
      : `${server.name} (${server.environmentId}) unwatched: no work of this Orca runs there${work}`
  }
  const seen = lease.lastSeenAt ? ` last seen ${lease.lastSeenAt}` : ''
  const watched = server.watched ?? lease.watched
  const unwatched = watched === false ? ' (not watched: no work of this Orca runs there)' : ''
  const lost = lease.state === 'lost' ? ` lost ${lease.lostAt} (${lease.lostReason})` : ''
  const away =
    lease.state === 'away'
      ? ` since ${lease.awaySince} (${lease.awayReason}${lease.awayReason === 'pool_suspended' ? '' : ', lost after ORCA_FEDERATION_AWAY_MAX_MS, 7 days by default'})`
      : ''
  const condition = lease.condition
    ? ` [${lease.condition}: re-pair or remove it, or run server-lost]`
    : ''
  return `${server.name} (${server.environmentId}) ${lease.state}${unwatched}${lease.gatewayPaused ? ' (paused: no credential gateway)' : ''}${away}${seen}${lost}${condition}, ${server.dispatchCount} dispatch(es)${work}`
}

function dispatchLine(lease: FederationDispatchLease): string {
  const resolution = lease.resolution ? ` resolved ${lease.resolution.kind}` : ''
  const reason = lease.reason ? ` (${lease.reason})` : ''
  return `  ${lease.dispatchId} on ${lease.environmentName ?? lease.environmentId}: ${lease.state}${reason}${resolution}`
}

export const ORCHESTRATION_SERVER_LEASE_HANDLERS: Record<string, CommandHandler> = {
  'orchestration server-list': async ({ client, json }) => {
    const result = await client.call<ServerLeaseListResult>('orchestration.serverLeaseList', {})
    printResult(result, json, (value) => {
      if (value.servers.length === 0) {
        return 'No paired servers.'
      }
      const watched = value.dispatches.filter((lease) => lease.state !== 'live')
      return [
        ...value.servers.map(serverLine),
        ...(watched.length > 0 ? ['Dispatches not live:', ...watched.map(dispatchLine)] : [])
      ].join('\n')
    })
  },

  'orchestration server-lost': async ({ flags, client, json }) => {
    const result = await client.call<{ lease: FederationServerLease }>(
      'orchestration.serverLeaseConfirmLost',
      { server: getRequiredStringFlag(flags, 'server') }
    )
    printResult(
      result,
      json,
      (value) =>
        `${value.lease.environmentName ?? value.lease.environmentId} marked lost; every worker of this Orca on it, of every Run, is reported lost for re-placement.`
    )
  },

  'orchestration server-away': async ({ flags, client, json }) => {
    await setAwayExpected(flags, client, json, true)
  },

  'orchestration server-back': async ({ flags, client, json }) => {
    await setAwayExpected(flags, client, json, false)
  },

  'orchestration server-left': async ({ flags, client, json }) => {
    const result = await client.call<{ lease: FederationServerLease }>(
      'orchestration.serverLeaseLeave',
      { server: getRequiredStringFlag(flags, 'server') }
    )
    printResult(
      result,
      json,
      (value) => `${value.lease.environmentName ?? value.lease.environmentId} left the fleet.`
    )
  },

  'orchestration lease-resolve': async ({ flags, client, json }) => {
    const dispatch = getRequiredStringFlag(flags, 'dispatch')
    const resolution = getRequiredStringFlag(flags, 'resolution')
    const result = await client.call<{ resolved: boolean; lease: FederationDispatchLease | null }>(
      'orchestration.dispatchLeaseResolve',
      {
        dispatch,
        resolution,
        replacement: getOptionalStringFlag(flags, 'replacement'),
        operation: getOptionalStringFlag(flags, 'operation')
      }
    )
    printResult(result, json, (value) =>
      value.resolved
        ? // resumed reopens the lease (no resolution left on it), so the asked one is named.
          `Lease of ${value.lease?.dispatchId ?? dispatch} resolved: ${value.lease?.resolution?.kind ?? resolution}${
            value.lease?.resolution?.kind === 'moving'
              ? ` (operation ${value.lease.resolution.operationId})`
              : ''
          }`
        : 'Not resolved: the dispatch is unknown or someone else resolved it first.'
    )
  }
}

async function setAwayExpected(
  flags: Parameters<CommandHandler>[0]['flags'],
  client: Parameters<CommandHandler>[0]['client'],
  json: boolean,
  expected: boolean
): Promise<void> {
  const result = await client.call<{ lease: FederationServerLease }>(
    'orchestration.serverLeaseSetAway',
    { server: getRequiredStringFlag(flags, 'server'), expected }
  )
  printResult(result, json, (value) => {
    const name = value.lease.environmentName ?? value.lease.environmentId
    return expected
      ? `${name} may go away: when it falls silent its work waits instead of turning suspect.`
      : `${name} is expected to stay up again.`
  })
}
