import { loadHosts, updateHostNameAndEndpoint } from '../../host-catalog/host-store'
import type { HostProfile } from '../../host-catalog/host-profile'
import type { RefreshHostClientOptions } from '../../transport/connection/rpc-client-context-contract'

export type SaveHostEditInput = {
  hostId: string
  personalName?: string | null
  endpoint?: string
  autoConnect?: boolean
  primeHosts: (hosts: HostProfile[]) => void
  refreshHostClient: (hostId: string, options?: RefreshHostClientOptions) => void
  onPersisted?: () => void
}

// Monotonic commit sequence fencing stale reloads across hosts and independent endpoint/autoConnect refreshes per host.
let latestCommittedSaveRevision = 0
const latestEndpointSaveRevisionByHost = new Map<string, number>()
const latestAutoConnectSaveRevisionByHost = new Map<string, number>()
const latestCommittedAutoConnectByHost = new Map<string, boolean>()

/** Persist Edit computer changes atomically, best-effort re-prime, and refresh the host client only when needed. */
export async function saveHostEdit(input: SaveHostEditInput): Promise<void> {
  const {
    hostId,
    personalName,
    endpoint,
    autoConnect,
    primeHosts,
    refreshHostClient,
    onPersisted
  } = input
  // Persist name+endpoint+autoConnect atomically; a removed host must throw rather than silently no-op.
  await updateHostNameAndEndpoint(hostId, {
    ...(personalName !== undefined ? { personalName } : {}),
    ...(endpoint !== undefined ? { endpoint } : {}),
    ...(autoConnect !== undefined ? { autoConnect } : {})
  })
  const saveRevision = ++latestCommittedSaveRevision
  if (endpoint !== undefined) {
    latestEndpointSaveRevisionByHost.set(hostId, saveRevision)
  }
  if (autoConnect !== undefined) {
    latestAutoConnectSaveRevisionByHost.set(hostId, saveRevision)
    latestCommittedAutoConnectByHost.set(hostId, autoConnect)
  }
  try {
    // Persistence already succeeded; failed re-prime must not report save failure. Later loadHosts picks up the committed data.
    const hosts = await loadHosts()
    if (latestCommittedSaveRevision === saveRevision) {
      primeHosts(hosts)
    }
  } catch {
    // best-effort re-prime; persisted data is unaffected
  }
  onPersisted?.()
  if (endpoint !== undefined) {
    if (latestEndpointSaveRevisionByHost.get(hostId) !== saveRevision) {
      return
    }
    const effectiveAutoConnect =
      (latestAutoConnectSaveRevisionByHost.get(hostId) ?? 0) > saveRevision
        ? latestCommittedAutoConnectByHost.get(hostId)
        : autoConnect
    // Why: the live client, even one riding the relay, and its primed profile hold the old address.
    refreshHostClient(
      hostId,
      effectiveAutoConnect !== undefined ? { autoConnect: effectiveAutoConnect } : undefined
    )
  } else if (autoConnect !== undefined) {
    if (latestAutoConnectSaveRevisionByHost.get(hostId) !== saveRevision) {
      return
    }
    // Keep an open host screen live while dropping a passive connection on disable or clearing a Disconnect hold on re-enable.
    refreshHostClient(hostId, { keepActive: true, autoConnect })
  }
}
