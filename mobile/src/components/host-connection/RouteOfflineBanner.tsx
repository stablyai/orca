import { useContext } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { BesideOwnListContext } from '../../layout/pane-size'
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

type RouteOfflineProps = {
  /** By default the route's computer. */
  hostId?: string
  hasData?: boolean
  /** When what it keeps was read. */
  asOf?: number | null
  /** The computer kept it current until the drop. */
  live?: boolean
  resizesOnce?: boolean
  /** The view's own host: a relayed server can be out while the paired desktop it rides stays connected.
   *  `online` says whether it answers where its client can't; `down`: known to be out, for a server
   *  that has no client then. */
  host?: { name: string; client: RpcClient | null; online?: boolean; down?: boolean }
}

/** The offline line over what a screen keeps while the computer its route is on is out. */
export function RouteOfflineBanner(props: RouteOfflineProps) {
  const line = useRouteOffline(props)
  return useContext(BesideOwnListContext) ? null : <HostOfflineBanner {...line} />
}

/** That line's words and state, for a screen that also changes with them. */
export function useRouteOffline({
  hostId: namedHostId,
  hasData = true,
  asOf = null,
  live = false,
  resizesOnce,
  host
}: RouteOfflineProps): Parameters<typeof HostOfflineBanner>[0] {
  const t = useMobileTranslation()
  const params = useLocalSearchParams<{ hostId?: string | string[] }>()
  const hostId = namedHostId ?? firstParam(params.hostId)
  const route = useWorkspaceClient(hostId)
  const inputs = useHostConnectionInputs(hostId)
  const routeHostName = useWorkspaceHostName(hostId)
  const link = useClientState(host?.client ?? null)
  // A screen has no client yet as it opens, which says nothing of the computer.
  const unknown = !host?.client && !host?.online && !host?.down
  // A page under another keeps its last props, so `online` counts only where the client can't tell.
  const online = host?.online ?? link === 'connected'
  const connState =
    unknown || host?.client === route.client
      ? route.state
      : online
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
  return { hostName: host?.name || routeHostName, state, resizesOnce }
}
