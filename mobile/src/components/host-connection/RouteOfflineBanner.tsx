import { useLocalSearchParams } from 'expo-router'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { firstParam } from '../../navigation/route-param-reader'
import { useClientState } from '../../query/host-mutation'
import { useHostConnectionInputs } from '../../transport/connection/client-context-connection-metrics'
import {
  classifyConnection,
  isConnectionOutage
} from '../../transport/connection/connection-health'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useWorkspaceClient } from '../../worktree/execution-hosts/use-workspace-client'
import { useWorkspaceHostName } from '../../worktree/execution-hosts/use-workspace-host-name'
import { HostOfflineBanner, useHostOfflineBanner } from './HostOfflineBanner'

/** The offline line over what a screen keeps while the computer its route is on is out. */
export function RouteOfflineBanner({
  hasData = true,
  asOf = null,
  live = false,
  resizesOnce,
  host
}: {
  hasData?: boolean
  /** When what it keeps was read. */
  asOf?: number | null
  /** The computer kept it current until the drop. */
  live?: boolean
  resizesOnce?: boolean
  /** The view's own host: a relayed server can be out while the paired desktop it rides stays connected. */
  host?: { name: string; client: RpcClient | null; online: boolean }
}) {
  const t = useMobileTranslation()
  const hostId = firstParam(useLocalSearchParams<{ hostId?: string | string[] }>().hostId)
  const route = useWorkspaceClient(hostId)
  const inputs = useHostConnectionInputs(hostId)
  const routeHostName = useWorkspaceHostName(hostId)
  const link = useClientState(host?.client ?? null)
  const connState = !host
    ? route.state
    : host.online
      ? 'connected'
      : link === 'connected'
        ? 'disconnected'
        : link
  const verdict = classifyConnection({ state: connState, ...inputs }, t)
  const state = useHostOfflineBanner({
    // The phone only ever dials the paired computer, a server's rows included.
    client: route.pairedHostClient,
    // Relay can refuse a pairing while the link only reads disconnected.
    connState: verdict.kind === 'auth-failed' ? verdict.kind : connState,
    lastConnectedAt: inputs.lastConnectedAt,
    outage: isConnectionOutage(verdict),
    hasData,
    asOf,
    live
  })
  return (
    <HostOfflineBanner
      hostName={host?.name || routeHostName}
      state={state}
      resizesOnce={resizesOnce}
    />
  )
}
