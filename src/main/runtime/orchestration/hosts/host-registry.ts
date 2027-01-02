import { errorMessage } from '#shared/errors/error-message'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { OrchestrationWorkerServer } from '../federation/environment-transport'
import { countHostLoads } from '../db/hosts/host-load'
import { listPoolMembers } from '../db/hosts/host-pool-store'
import { getStoredHost, hostSettings, recordHostFacts } from '../db/hosts/host-registry-store'
import {
  COORDINATOR_HOST_ID,
  type HostFacts,
  type HostLogin
} from '#shared/orchestration/hosts/host-registry-contract'
import type { PlacementCandidate } from '#shared/orchestration/hosts/host-placement'
import { readHostLeaseStates, type LeaseSourceRuntime } from './host-lease-states'
import { hostFactsAreFresh, probeHostFacts, type HostFactsRuntime } from './host-facts'
import { readHostLogins } from './host-logins'
import { rememberPairing } from './credential-gateway/gateway-git-mapping'
import { readHostResources } from '../../hosts/host-resources'
import { drainingHostIds } from '../db/hosts/host-drain-store'
import { isFleetDashboardOn, type FleetSwitchHost } from '../fleet-dashboard/fleet-dashboard-switch'
import type { WorkerFleetHost } from '../federation/worker-fleet-switch'
import { resolveHostRoles } from './host-fleet-role'
import { heavyPodHosts } from '../worker-join/pool-manager/on-demand-pool-placement'
import { readOwnComputerUse } from '../../hosts/host-computer-use'

export type HostRegistryRuntime = HostFactsRuntime & {
  readonly parts: {
    readonly orchestration: {
      getOrchestrationDb(): OrchestrationDb
      listOrchestrationWorkerServers(): Promise<readonly { environmentId: string; name: string }[]>
      resolveOrchestrationWorkerServer(selector: string): Promise<OrchestrationWorkerServer>
    }
    /** Where this coordinator puts worktrees, for its own free-disk figure. */
    readonly host: {
      readWorktreeRoot?(): string | undefined
      /** Names this runtime to its updater, which knows the running version. */
      getRuntimeId?(): string
    }
  }
} & FleetSwitchHost &
  WorkerFleetHost &
  LeaseSourceRuntime

/** never: the stored facts only; stale: ask hosts whose facts are old; always: ask every host. */
export type FactsRefresh = 'never' | 'stale' | 'always'

export type HostListOptions = {
  refresh: FactsRefresh
  /** Ask each askable host which agent logins it has (for agent placement). */
  logins?: boolean
  /** Ask only this host; the others keep their stored facts. */
  only?: string
  /** Facts older than this are asked again (stale refresh); the registry's default otherwise. */
  maxAgeMs?: number
}

/** This Orca's own version, the one status.get gives a paired client; null when it can't tell. */
export async function ownAppVersion(runtime: {
  parts: Pick<HostRegistryRuntime['parts'], 'host'>
}): Promise<string | null> {
  if (!runtime.parts.host.getRuntimeId) {
    return null
  }
  try {
    const { getRemoteServerUpdaterSnapshot } =
      await import('../../hosts/management/remote-server-updater')
    return (
      (await getRemoteServerUpdaterSnapshot(runtime.parts.host.getRuntimeId())).appVersion || null
    )
  } catch {
    return null
  }
}

async function coordinatorFacts(runtime: HostRegistryRuntime): Promise<HostFacts> {
  return {
    os: process.platform,
    appVersion: await ownAppVersion(runtime),
    machineName: null,
    installationId: null,
    agents: null,
    resources: await readHostResources(runtime.parts?.host?.readWorktreeRoot?.()).catch(() => null),
    computerUse: await readOwnComputerUse(() => runtime.parts.host.requireStore?.().getSettings()),
    observedAt: new Date().toISOString()
  }
}

function errorText(error: unknown): string {
  return errorMessage(error)
}

type Asked = { probeError: string | null; logins: HostLogin[] | null }

/** Asks one host about itself (and its logins) and records the facts. */
async function askHost(
  runtime: HostRegistryRuntime,
  server: OrchestrationWorkerServer,
  refreshFacts: boolean,
  wantLogins: boolean
): Promise<Asked> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  try {
    if (refreshFacts) {
      const facts = await probeHostFacts(runtime, server.environmentId)
      const { identityChanged } = recordHostFacts(
        db,
        server.environmentId,
        facts,
        server.peerFingerprint
      )
      if (identityChanged) {
        console.warn(
          `[orchestration] Host ${server.name} reports another installation; its trust is now none.`
        )
      }
    }
  } catch (error) {
    return { probeError: errorText(error), logins: null }
  }
  return {
    probeError: null,
    logins: wantLogins ? await readHostLogins(runtime, server.environmentId) : null
  }
}

/**
 * The one answer to "what is this host": every paired server plus this coordinator, with the
 * owner's settings (trust only under the pairing it was given to), the host's last facts, its
 * lease state read live, and the work it runs now. Hosts liveness does not see as live are never
 * asked, so a sleeping host is not woken by a list.
 */
export async function listRegisteredHosts(
  runtime: HostRegistryRuntime,
  options: HostListOptions
): Promise<PlacementCandidate[]> {
  const listed = await runtime.parts.orchestration.listOrchestrationWorkerServers()
  const servers = await Promise.all(
    listed.map((s) => runtime.parts.orchestration.resolveOrchestrationWorkerServer(s.environmentId))
  )
  for (const server of servers) {
    rememberPairing(server.environmentId, server.peerFingerprint)
  }
  const leases = readHostLeaseStates(runtime)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  // A pool member that is not ready (suspended, waking, going away) takes no work and is not asked.
  const memberStates = new Map(
    listPoolMembers(db).flatMap((m) => (m.environmentId ? [[m.environmentId, m.state]] : []))
  )
  const nowMs = Date.now()
  const asked = new Map<string, Asked>()
  await Promise.all(
    servers.map(async (server) => {
      if (options.only !== undefined && server.environmentId !== options.only) {
        return
      }
      const lease = leases.get(server.environmentId) ?? null
      const member = memberStates.get(server.environmentId)
      if (member !== undefined && member !== 'ready') {
        asked.set(server.environmentId, { probeError: `pool member is ${member}`, logins: null })
        return
      }
      // A host asked by name (a pool member just woken) is asked whatever its lease still says.
      if (lease !== null && lease !== 'live' && options.only === undefined) {
        return
      }
      const stale = !hostFactsAreFresh(
        getStoredHost(db, server.environmentId)?.facts ?? null,
        nowMs,
        options.maxAgeMs
      )
      const refresh = options.refresh === 'always' || (options.refresh === 'stale' && stale)
      if (refresh || options.logins) {
        asked.set(server.environmentId, await askHost(runtime, server, refresh, !!options.logins))
      }
    })
  )
  const ownFacts = await coordinatorFacts(runtime)
  const loads = countHostLoads(db, [COORDINATOR_HOST_ID, ...servers.map((s) => s.environmentId)])
  // A drain only holds while the owner has Fleet on; turned off, the host takes work again.
  const draining = isFleetDashboardOn(runtime) ? drainingHostIds(db) : new Set<string>()
  const roles = resolveHostRoles(runtime, servers, loads)
  const heavyPods = heavyPodHosts(db)
  const entries = [
    { environmentId: COORDINATOR_HOST_ID, name: COORDINATOR_HOST_ID, peerFingerprint: null },
    ...servers
  ]
  return entries.map(({ environmentId, name, peerFingerprint }) => {
    const stored = getStoredHost(db, environmentId)
    const settings = hostSettings(db, environmentId, peerFingerprint)
    return {
      hostClass: settings.hostClass,
      accepts: settings.accepts,
      trust: settings.trust,
      labels: settings.labels,
      maxWorkers: settings.maxWorkers,
      environmentId,
      name,
      facts: environmentId === COORDINATOR_HOST_ID ? ownFacts : (stored?.facts ?? null),
      leaseState: leases.get(environmentId) ?? null,
      load: loads.get(environmentId) ?? 0,
      identityChangedAt: stored?.identityChangedAt ?? null,
      probeError: asked.get(environmentId)?.probeError ?? null,
      logins: asked.get(environmentId)?.logins ?? null,
      ...(draining.has(environmentId) ? { draining: true } : {}),
      ...(heavyPods.has(environmentId) ? { heavyPod: heavyPods.get(environmentId) } : {}),
      ...roles.get(environmentId)
    }
  })
}
