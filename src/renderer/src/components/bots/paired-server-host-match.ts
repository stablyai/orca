// Which of this app's agent hosts a paired server's agents can reach: each host keeps its own pairings,
// so a server is matched across hosts by its host key, never by one host's environment id.
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { PairedServerListItem } from '../../../../shared/rpc-contract/paired-server-asks-params'

/** What one agent host says about itself: its installation id and the servers it is paired to. */
export type PairedServerHostRead = {
  installationId: string | null
  servers: readonly PairedServerListItem[]
}

/** The host key of the server at `environmentId` in `host`'s pairings, once known to send asks; a
 *  server not probed yet counts as one that can't. */
export function pairedServerKeyOf(
  host: PairedServerHostRead | undefined,
  environmentId: string
): string | null {
  const server = host?.servers.find((entry) => entry.environmentId === environmentId)
  return server?.supported === true ? server.serverKey : null
}

/** The agent hosts, other than the server's own, that are paired to the server with `serverKey`,
 *  each with the installation id its agents are addressed by from that server. */
export function hostsPairedToServer(
  reads: ReadonlyMap<ExecutionHostId, PairedServerHostRead>,
  serverKey: string,
  serverHostId: ExecutionHostId
): ReadonlyMap<ExecutionHostId, string> {
  const hosts = new Map<ExecutionHostId, string>()
  for (const [hostId, read] of reads) {
    if (hostId === serverHostId || !read.installationId) {
      continue
    }
    if (read.servers.some((entry) => entry.serverKey === serverKey && entry.supported === true)) {
      hosts.set(hostId, read.installationId)
    }
  }
  return hosts
}

/** The agent host whose installation id is `installationId`; null when no listed host is. */
export function hostWithInstallation(
  reads: ReadonlyMap<ExecutionHostId, PairedServerHostRead>,
  installationId: string
): ExecutionHostId | null {
  for (const [hostId, read] of reads) {
    if (read.installationId === installationId) {
      return hostId
    }
  }
  return null
}

/** The other servers that `serverHost` is paired to outbound, mapped from this app's host id
 *  (`runtime:<desktopEnvId>`) to `serverHost`'s own environment id for `--on <server>`. */
export function outboundServersOfHost(
  local: PairedServerHostRead | undefined,
  serverHost: PairedServerHostRead | undefined,
  serverHostId: ExecutionHostId
): ReadonlyMap<ExecutionHostId, string> {
  if (!local || !serverHost) {
    return new Map()
  }
  const selfKey =
    local.servers.find((entry) => toRuntimeExecutionHostId(entry.environmentId) === serverHostId)
      ?.serverKey ?? null
  const outboundByKey = new Map<string, string>()
  for (const entry of serverHost.servers) {
    if (!entry.serverKey || !entry.environmentId || entry.sharedAgentName) {
      continue
    }
    if (!outboundByKey.has(entry.serverKey)) {
      outboundByKey.set(entry.serverKey, entry.environmentId)
    }
  }
  const outbound = new Map<ExecutionHostId, string>()
  for (const entry of local.servers) {
    if (
      !entry.serverKey ||
      !entry.environmentId ||
      entry.sharedAgentName ||
      (selfKey !== null && entry.serverKey === selfKey)
    ) {
      continue
    }
    const desktopHostId = toRuntimeExecutionHostId(entry.environmentId)
    if (desktopHostId === serverHostId) {
      continue
    }
    const remoteEnvironmentId = outboundByKey.get(entry.serverKey)
    if (remoteEnvironmentId) {
      outbound.set(desktopHostId, remoteEnvironmentId)
    }
  }
  return outbound
}
