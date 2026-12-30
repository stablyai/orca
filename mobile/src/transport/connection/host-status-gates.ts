import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { ConnectionState } from './connection-state'
import { evaluateCompat, type CompatVerdict } from './protocol-compat'
import { hostStatusSchema, type HostStatusReply } from '../hosts/host-status-reply-schema'
import { normalizeHostAppVersion } from '../../host-descriptors/host-app-version'
import { recordHostAppVersion } from '../../host-descriptors/host-app-version-store'
import { recordHostDescriptorFromStatus } from '../../host-descriptors/host-descriptor-recorder'
import {
  readConnectionStatusProbe,
  readRuntimeStatusProbe,
  recordRuntimeStatusProbe,
  startRuntimeStatusProbe
} from './runtime-status-probe'
import { hostConnectionEpoch, seedConnectionHostStatus } from '../../query/host-status-query'

export type HostStatusGates = {
  /** The paired host this gate belongs to; absent when scoped to a non-paired server client. */
  hostId?: string
  hostCapabilities: string[]
  floatingWorkspaceEnabled: boolean
  desktopAppVersion: string | null
  compatVerdict: CompatVerdict
  // Expose reply protocol fields for consumers with their own compatibility windows.
  hostProtocolWindow: HostProtocolWindow
  statusPending: boolean
  // Distinguish readable old-host status from no usable answer; only the former may justify a terminal compatibility wall.
  statusReadable: boolean
  statusRetrying?: boolean
  /** The host's store identity, which cross-store parent records name; absent when unknown. */
  hostInstallationId?: string
  /** Source of this route's runtime proof. Pending until its own read settles, null on failure. */
  runtimeSource?: RpcClient | null
  /** The executing host's OS; absent when unknown. */
  hostPlatform?: NodeJS.Platform
  /** The paired Windows host's configured terminal shell; absent when unreported. */
  terminalWindowsShell?: string | null
  /** Whether and how the host updates itself; absent from hosts that predate it. */
  hostUpdateSupport?: HostUpdateSupport
  /** This phone paired with a desktop link, so the host shows it no chats; absent from hosts that predate it. */
  agentSessionsHidden?: true
  /** True once this mount's own status read (or a complete fresh shell seed) has settled on the live connection. */
  statusRefreshed?: true
}

export type HostUpdateSupport = NonNullable<HostStatusReply['remoteUpdateSupport']>

// statusPending is not stored: pending-ness belongs to the live connection, not to the answer.
type LoadedHostStatusGates = Omit<HostStatusGates, 'statusPending'> & {
  hostId: string | undefined
  client: RpcClient
  epoch: string
  shellStatus: unknown
}

type HostProtocolWindow = Pick<HostStatusReply, 'protocolVersion' | 'minCompatibleMobileVersion'>

const EMPTY_HOST_CAPABILITIES: string[] = []
// Keep sentinel identity stable for consumers; explicit undefined keys match salvaged reply fields and mean oldest host/no floor.
const EMPTY_HOST_PROTOCOL_WINDOW: HostProtocolWindow = {
  protocolVersion: undefined,
  minCompatibleMobileVersion: undefined
}

const UNREADABLE_STATUS_GATES: Omit<HostStatusGates, 'statusPending'> = {
  hostCapabilities: EMPTY_HOST_CAPABILITIES,
  floatingWorkspaceEnabled: false,
  desktopAppVersion: null,
  compatVerdict: { kind: 'ok' },
  hostProtocolWindow: EMPTY_HOST_PROTOCOL_WINDOW,
  statusReadable: false
}

/** What a readable status means to this client: the verdict is this build's own window check. */
function hostStatusGatesFromStatus(
  status: HostStatusReply
): Omit<HostStatusGates, 'statusPending'> {
  return {
    hostCapabilities: status.capabilities ?? [],
    floatingWorkspaceEnabled: status.floatingWorkspaceEnabled === true,
    desktopAppVersion: normalizeHostAppVersion(status.appVersion),
    compatVerdict: evaluateCompat({
      desktopProtocolVersion: status.protocolVersion,
      desktopMinCompatibleMobileVersion: status.minCompatibleMobileVersion
    }),
    hostProtocolWindow: {
      protocolVersion: status.protocolVersion,
      minCompatibleMobileVersion: status.minCompatibleMobileVersion
    },
    statusReadable: true,
    ...(status.hostDescriptor?.installationId
      ? { hostInstallationId: status.hostDescriptor.installationId }
      : {}),
    ...(status.hostPlatform ? { hostPlatform: status.hostPlatform } : {}),
    ...(status.terminalWindowsShell !== undefined
      ? { terminalWindowsShell: status.terminalWindowsShell }
      : {}),
    ...(status.remoteUpdateSupport ? { hostUpdateSupport: status.remoteUpdateSupport } : {}),
    ...(status.agentSessionsHidden === true ? { agentSessionsHidden: true as const } : {})
  }
}

// Keyed by the cached answer so a connection's proven gates keep one identity across renders.
const gatesByProbedStatus = new WeakMap<HostStatusReply, HostStatusGates>()

// Draw at once from the status this connection already proved; the gate's own read still refreshes live capabilities.
function readProbedGates(
  client: RpcClient | null,
  connState: ConnectionState
): HostStatusGates | null {
  const status = client && connState === 'connected' ? readConnectionStatusProbe(client) : undefined
  if (!status) {
    return null
  }
  let gates = gatesByProbedStatus.get(status)
  if (!gates) {
    gates = { ...hostStatusGatesFromStatus(status), statusPending: false }
    gatesByProbedStatus.set(status, gates)
  }
  return gates
}

function useConnectionVerification(
  client: RpcClient | null,
  connState: ConnectionState,
  loaded: LoadedHostStatusGates | null,
  epoch: string,
  shellStatus: unknown,
  hasCompleteSeed: boolean
) {
  // Keep proven capabilities across drops while marking them unverified until the reconnect read settles.
  const [unverified, setUnverified] = useState(false)
  // Ignore initial null client during useHostClient acquisition so mount still uses a fresh complete seed.
  const [everConnected, setEverConnected] = useState(false)
  // Latch once disconnected so a transient reconnect failure clearing `unverified` never cancels its own retry.
  const [dropped, setDropped] = useState(false)

  if (connState === 'connected' && client !== null && !everConnected) {
    setEverConnected(true)
  }
  const disconnected = connState !== 'connected' || (everConnected && !client)
  // A state frame can advance the connection while the page still holds the previous init.
  const newConnection = loaded?.client !== client || loaded?.epoch !== epoch
  const freshSeed = hasCompleteSeed && newConnection && shellStatus !== loaded?.shellStatus
  if (client && !disconnected && dropped && freshSeed) {
    setDropped(false)
    setUnverified(false)
  }
  const missedDrop = loaded?.client === client && newConnection && !freshSeed
  if ((disconnected || missedDrop) && (!unverified || !dropped)) {
    if (!unverified) {
      setUnverified(true)
    }
    if (!dropped) {
      setDropped(true)
    }
  }
  return { unverified, setUnverified, dropped, freshSeed }
}

export function useHostStatusGates(args: {
  hostId: string | undefined
  client: RpcClient | null
  connState: ConnectionState
}): HostStatusGates {
  const { hostId, client, connState } = args
  const [loaded, setLoaded] = useState<LoadedHostStatusGates | null>(null)
  // A page starts from the status its shell already proved, so its first mount skips a round trip.
  const epoch = client ? hostConnectionEpoch(client) : ''
  const shellStatus = client?.getShellHostStatus?.() ?? null
  const seededStatus = useMemo(() => {
    const status = shellStatus === null ? null : hostStatusSchema.safeParse(shellStatus)
    return status?.success ? status.data : null
  }, [shellStatus])
  const seeded = useMemo(
    () => (seededStatus ? hostStatusGatesFromStatus(seededStatus) : null),
    [seededStatus]
  )
  const hasCompleteSeed = seededStatus !== null && client?.isShellHostStatusComplete?.() === true
  const { unverified, setUnverified, dropped, freshSeed } = useConnectionVerification(
    client,
    connState,
    loaded,
    epoch,
    shellStatus,
    hasCompleteSeed
  )
  const seededRef = useRef({ seededStatus, seeded, shellStatus })
  useLayoutEffect(() => {
    seededRef.current = { seededStatus, seeded, shellStatus }
    if (connState === 'connected' && client && hasCompleteSeed && !dropped && seededStatus) {
      // Seed page-world status caches before child passive effects run without clobbering fresher live probes.
      if (readRuntimeStatusProbe(client) === undefined) {
        recordRuntimeStatusProbe(client, seededStatus)
      }
      seedConnectionHostStatus(client, seededStatus)
    }
  })

  useEffect(() => {
    if (connState !== 'connected' || !client) {
      return
    }
    if (hasCompleteSeed && !dropped) {
      const { seededStatus: status, seeded: gates, shellStatus } = seededRef.current
      if (gates) {
        setLoaded((prev) =>
          prev !== null &&
          prev.hostId === hostId &&
          prev.client === client &&
          prev.epoch === epoch &&
          prev.statusReadable
            ? prev
            : { hostId, client, epoch, shellStatus, ...gates }
        )
      }
      if (hostId && gates?.desktopAppVersion) {
        void recordHostAppVersion(hostId, gates.desktopAppVersion)
      }
      if (hostId && status) {
        recordHostDescriptorFromStatus(hostId, status)
      }
      return
    }
    return startHostStatusRead(client, hostId, (gates) => {
      setLoaded({ hostId, client, epoch, shellStatus: seededRef.current.shellStatus, ...gates })
      setUnverified(false)
    })
  }, [client, connState, dropped, epoch, hasCompleteSeed, hostId, setUnverified])

  // Why: effects run after render, so key loaded gates by host and client to fail closed during route reuse.
  const proven =
    loaded && loaded.hostId === hostId && loaded.client === client && !freshSeed ? loaded : null
  const connectedClient = connState === 'connected' && client !== null
  const statusRefreshed =
    connectedClient &&
    !unverified &&
    (proven?.statusReadable === true || (hasCompleteSeed && !dropped))
  const runtimeSource = statusRefreshed
    ? client
    : (proven && !unverified) || connState === 'auth-failed' || connState === 'disconnected'
      ? null
      : undefined
  const probed = readProbedGates(client, connState)
  const probedWithHost = useMemo(
    () =>
      probed
        ? {
            ...probed,
            runtimeSource,
            ...(hostId ? { hostId } : {}),
            ...(statusRefreshed ? { statusRefreshed: true as const } : {})
          }
        : null,
    [probed, hostId, statusRefreshed, runtimeSource]
  )
  const fallbackGates = useMemo<HostStatusGates>(() => {
    const withHost = (gates: HostStatusGates): HostStatusGates => ({
      ...gates,
      runtimeSource,
      ...(hostId ? { hostId } : {})
    })
    // A fresh shell verdict replaces even a readable answer from the previous connection.
    if (
      (!proven || (!proven.statusReadable && hasCompleteSeed && !dropped)) &&
      seeded &&
      !unverified &&
      connectedClient
    ) {
      return withHost({
        ...seeded,
        statusPending: false,
        ...(hasCompleteSeed && !dropped ? { statusRefreshed: true as const } : {})
      })
    }
    if (!proven) {
      return withHost({
        hostCapabilities: EMPTY_HOST_CAPABILITIES,
        floatingWorkspaceEnabled: false,
        desktopAppVersion: null,
        compatVerdict: { kind: 'ok' },
        hostProtocolWindow: EMPTY_HOST_PROTOCOL_WINDOW,
        statusPending: connectedClient,
        statusReadable: false
      })
    }
    return withHost({
      hostCapabilities: proven.hostCapabilities,
      floatingWorkspaceEnabled: proven.floatingWorkspaceEnabled,
      desktopAppVersion: proven.desktopAppVersion,
      compatVerdict: proven.compatVerdict,
      hostProtocolWindow: proven.hostProtocolWindow,
      statusReadable: proven.statusReadable,
      statusRetrying: proven.statusRetrying,
      statusPending: connState === 'connected' && unverified,
      ...(statusRefreshed ? { statusRefreshed: true as const } : {}),
      ...(proven.hostInstallationId ? { hostInstallationId: proven.hostInstallationId } : {}),
      ...(proven.hostPlatform ? { hostPlatform: proven.hostPlatform } : {}),
      ...(proven.terminalWindowsShell !== undefined
        ? { terminalWindowsShell: proven.terminalWindowsShell }
        : {}),
      ...(proven.hostUpdateSupport ? { hostUpdateSupport: proven.hostUpdateSupport } : {}),
      ...(proven.agentSessionsHidden ? { agentSessionsHidden: true as const } : {})
    })
  }, [
    hostId,
    proven,
    seeded,
    unverified,
    connectedClient,
    connState,
    hasCompleteSeed,
    dropped,
    statusRefreshed,
    runtimeSource
  ])

  return probedWithHost ?? fallbackGates
}

// Settle closed on first failure while the owned probe keeps retrying; return its stop function to React.
function startHostStatusRead(
  client: RpcClient,
  hostId: string | undefined,
  settle: (gates: Omit<HostStatusGates, 'statusPending'>) => void
): () => void {
  let reportedRetry = false
  // Settle conservative gates once so transient failures cannot trap navigation or repeatedly rerender identical state.
  const reportRetry = () => {
    if (!reportedRetry) {
      reportedRetry = true
      settle({ ...UNREADABLE_STATUS_GATES, statusRetrying: true })
    }
  }
  return startRuntimeStatusProbe(
    client,
    (status) => {
      // A status this app cannot decode reads the same on every retry, so the probe stops on it.
      if (!status) {
        settle(UNREADABLE_STATUS_GATES)
        return
      }
      const gates = hostStatusGatesFromStatus(status)
      const { compatVerdict: verdict, desktopAppVersion } = gates
      if (hostId && desktopAppVersion) {
        void recordHostAppVersion(hostId, desktopAppVersion)
      }
      if (hostId) {
        // Record here too because pages lack the connection-layer probe; the recorder tolerates duplicate feeds.
        recordHostDescriptorFromStatus(hostId, status)
      }
      settle(gates)
      if (verdict.kind === 'blocked') {
        // Why: support breadcrumb to confirm a block fired vs a render bug; no PII, just version ints.
        console.warn('[protocol-compat] blocked', {
          reason: verdict.reason,
          desktopVersion: verdict.desktopVersion,
          requiredMobileVersion: verdict.requiredMobileVersion,
          requiredDesktopVersion: verdict.requiredDesktopVersion
        })
      }
    },
    reportRetry
  )
}
