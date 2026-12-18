import {
  getRuntimeSshAccess,
  type PublicKnownRuntimeEnvironment
} from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { HostPairedEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/paired-environments-contract'
import { classifyRemotePairingHostname } from '../../../../../../shared/remote-runtime/pairing/remote-pairing-address'
import { formatRuntimeEndpointAddress } from '../server-rows/runtime-server-row-presentation'

export const THIS_MACHINE_NODE_ID = 'this-machine'

export type ConnectionRouteKind = 'ssh-tunnel' | 'tailscale' | 'lan' | 'internet' | 'loopback'

export type ConnectionRoute = {
  id: string
  kind: ConnectionRouteKind
  address: string | null
  inUse: boolean
}

/** What a server said about the servers it pairs with; older servers lack the method. */
export type PairedEnvironmentsReport =
  | { kind: 'reported'; environments: readonly HostPairedEnvironment[] }
  | { kind: 'unsupported' }
  | { kind: 'unavailable' }

export type ConnectionsMapNode =
  | { kind: 'this-machine'; id: typeof THIS_MACHINE_NODE_ID; name: string }
  | {
      kind: 'server'
      id: string
      environment: PublicKnownRuntimeEnvironment
      name: string
      routes: ConnectionRoute[]
      report: PairedEnvironmentsReport | undefined
    }
  | { kind: 'phone'; id: string; deviceId: string; name: string; lastSeenAt: number }
  | { kind: 'external'; id: string; name: string; pairedFromIds: string[] }

export type ConnectionsMapEdgeKind = 'route' | 'federation' | 'phone'

export type ConnectionsMapEdge = {
  id: string
  kind: ConnectionsMapEdgeKind
  from: string
  to: string
  /** Both ends dial each other. */
  mutual: boolean
}

export type ConnectionsMapGraph = {
  nodes: ConnectionsMapNode[]
  edges: ConnectionsMapEdge[]
}

export type ConnectionsMapInput = {
  thisMachine: { name: string; runtimeId: string | null }
  environments: readonly PublicKnownRuntimeEnvironment[]
  reports: Readonly<Record<string, PairedEnvironmentsReport | undefined>>
  phones: readonly { deviceId: string; name: string; lastSeenAt: number }[]
  sshTargetLabel?: (sshTargetId: string) => string | undefined
}

export function classifyConnectionRoutes(
  environment: PublicKnownRuntimeEnvironment,
  sshTargetLabel?: (sshTargetId: string) => string | undefined
): ConnectionRoute[] {
  const sshAccess = getRuntimeSshAccess(environment)
  const tunneled = Boolean(sshAccess) || environment.connectionDependency === 'ssh-tunnel'
  return environment.endpoints.map((endpoint) => {
    const address = formatRuntimeEndpointAddress(endpoint.endpoint)
    const kind = classifyEndpointKind(endpoint.endpoint, tunneled)
    return {
      id: endpoint.id,
      kind,
      address:
        kind === 'ssh-tunnel' && sshAccess
          ? (sshTargetLabel?.(sshAccess.sshTargetId) ?? address)
          : address,
      inUse: endpoint.id === environment.preferredEndpointId
    }
  })
}

function classifyEndpointKind(endpoint: string, tunneled: boolean): ConnectionRouteKind {
  let hostname: string
  try {
    hostname = new URL(endpoint).hostname
  } catch {
    return 'internet'
  }
  switch (classifyRemotePairingHostname(hostname)) {
    case 'loopback':
      // A loopback endpoint on a tunneled server is the local end of its SSH tunnel.
      return tunneled ? 'ssh-tunnel' : 'loopback'
    // Tailscale's IPv4 peers sit in the CGNAT range that classifies as vpn.
    case 'tailscale':
    case 'vpn':
      return 'tailscale'
    case 'lan':
      return 'lan'
    case 'public':
    case 'custom':
      return 'internet'
  }
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}\n${b}` : `${b}\n${a}`
}

/** Match a server's report entry to a machine this computer knows: host key first, then runtime id. */
function resolvePairedNodeId(
  entry: HostPairedEnvironment,
  sourceId: string,
  input: ConnectionsMapInput
): string | null {
  const known = input.environments.find(
    (environment) =>
      environment.id !== sourceId &&
      ((entry.hostKeyFingerprint !== undefined &&
        environment.hostKeyFingerprint === entry.hostKeyFingerprint) ||
        (entry.runtimeId !== null && environment.runtimeId === entry.runtimeId))
  )
  if (known) {
    return known.id
  }
  if (entry.runtimeId !== null && entry.runtimeId === input.thisMachine.runtimeId) {
    return THIS_MACHINE_NODE_ID
  }
  return null
}

function externalNodeId(entry: HostPairedEnvironment, sourceId: string): string {
  if (entry.hostKeyFingerprint) {
    return `external:key:${entry.hostKeyFingerprint}`
  }
  return entry.runtimeId
    ? `external:runtime:${entry.runtimeId}`
    : `external:${sourceId}:${entry.id}`
}

export function buildConnectionsMapGraph(input: ConnectionsMapInput): ConnectionsMapGraph {
  const nodes: ConnectionsMapNode[] = [
    { kind: 'this-machine', id: THIS_MACHINE_NODE_ID, name: input.thisMachine.name }
  ]
  const edges = new Map<string, ConnectionsMapEdge>()
  const addEdge = (kind: ConnectionsMapEdgeKind, from: string, to: string): void => {
    if (from === to) {
      return
    }
    const key = pairKey(from, to)
    const existing = edges.get(key)
    if (existing) {
      if (existing.from === to) {
        existing.mutual = true
      }
      return
    }
    edges.set(key, { id: `${kind}:${from}->${to}`, kind, from, to, mutual: false })
  }

  for (const phone of input.phones) {
    nodes.push({
      kind: 'phone',
      id: `phone:${phone.deviceId}`,
      deviceId: phone.deviceId,
      name: phone.name,
      lastSeenAt: phone.lastSeenAt
    })
    addEdge('phone', `phone:${phone.deviceId}`, THIS_MACHINE_NODE_ID)
  }

  for (const environment of input.environments) {
    nodes.push({
      kind: 'server',
      id: environment.id,
      environment,
      name: environment.name,
      routes: classifyConnectionRoutes(environment, input.sshTargetLabel),
      report: input.reports[environment.id]
    })
    addEdge('route', THIS_MACHINE_NODE_ID, environment.id)
  }

  const externals = new Map<string, Extract<ConnectionsMapNode, { kind: 'external' }>>()
  for (const environment of input.environments) {
    const report = input.reports[environment.id]
    if (report?.kind !== 'reported') {
      continue
    }
    for (const entry of report.environments) {
      const target = resolvePairedNodeId(entry, environment.id, input)
      if (target) {
        addEdge('federation', environment.id, target)
        continue
      }
      const id = externalNodeId(entry, environment.id)
      const external = externals.get(id)
      if (external) {
        if (!external.pairedFromIds.includes(environment.id)) {
          external.pairedFromIds.push(environment.id)
        }
      } else {
        externals.set(id, {
          kind: 'external',
          id,
          name: entry.name,
          pairedFromIds: [environment.id]
        })
      }
      addEdge('federation', environment.id, id)
    }
  }
  nodes.push(...externals.values())
  return { nodes, edges: [...edges.values()] }
}

/** Names of the machines a node links to, for details and screen-reader text. */
export function linkedNodeNames(graph: ConnectionsMapGraph, nodeId: string): string[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node.name]))
  return graph.edges
    .filter((edge) => edge.from === nodeId || edge.to === nodeId)
    .map((edge) => byId.get(edge.from === nodeId ? edge.to : edge.from))
    .filter((name): name is string => name !== undefined)
}
