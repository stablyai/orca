import { useEffect, useMemo } from 'react'
import type { HostStatusGates } from '../../transport/connection/host-status-gates'
import type { HostStatusReply } from '../../transport/hosts/host-status-reply-schema'
import {
  markCompleteShellHostStatus,
  provenHostStatus
} from '../../transport/connection/proven-host-status'
import { readConnectionStatusProbe } from '../../transport/connection/runtime-status-probe'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { readMobileWebShellReachability } from './mobile-web-shell-reachability'
import { isEarlyConnectRetry } from '../../transport/connection/connection-health'
import type { MobileWebShellGates } from '../session/mobile-web-shell-session-contract'

/** Feeds the host route's gates to the shell session, and returns the status they proved for the page's init. */
export function useMobileWebShellGates(args: {
  gates: HostStatusGates
  connState: ConnectionState
  client: RpcClient | null
  // A new host or pathname rebuilds the session, which must hear the gates again.
  rearmKey: string
  onGates: (gates: MobileWebShellGates) => void
}): HostStatusReply | null {
  const { gates, connState, client, rearmKey, onGates } = args
  const { statusPending, statusReadable, statusRetrying, hostCapabilities, hostProtocolWindow } =
    gates
  const reachability = readMobileWebShellReachability(connState, client)
  const retrying =
    client !== null && isEarlyConnectRetry(connState, () => client.getReconnectAttempt())
  useEffect(() => {
    onGates({
      statusPending,
      statusReadable,
      statusRetrying,
      reachability,
      retrying,
      hostCapabilities,
      hostStatus: hostProtocolWindow
    })
    // Host and pathname rebuild the session; re-arm even on an unchanged verdict or the fresh session would remain checking.
  }, [
    onGates,
    hostCapabilities,
    rearmKey,
    hostProtocolWindow,
    reachability,
    retrying,
    statusPending,
    statusReadable,
    statusRetrying
  ])
  const raw =
    connState === 'connected' && client !== null ? readConnectionStatusProbe(client) : undefined
  const refreshedRaw = useMemo(
    () =>
      raw !== undefined && gates.statusRefreshed === true ? markCompleteShellHostStatus(raw) : null,
    [raw, gates.statusRefreshed]
  )
  // Proven gates outlive a drop; the page must not be seeded from a connection that is gone.
  if (connState !== 'connected' || client === null) {
    return null
  }
  const proven = provenHostStatus(gates)
  if (proven === null) {
    return null
  }
  // Prefer the full status this connection proved (preserving machineName/hostMachine too).
  return refreshedRaw ?? raw ?? proven
}
