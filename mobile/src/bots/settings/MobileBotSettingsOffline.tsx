import {
  HostOfflineBanner,
  useHostOfflineBanner
} from '../../components/host-connection/HostOfflineBanner'
import { useClientState } from '../../query/host-mutation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

/** The offline line under a Settings page's header, or over a kept Items list, while the host can't be reached. */
export function MobileBotSettingsOffline(props: {
  hostName: string
  client: RpcClient | null
  /** The panel's own reachability: a relayed server can be out while the paired desktop it rides stays connected. */
  online?: boolean
}) {
  const { client, online } = props
  const live = useClientState(client)
  const banner = useHostOfflineBanner({
    client,
    connState: online === false ? 'disconnected' : live,
    lastConnectedAt: client?.getLastConnectedAt() ?? null,
    outage: false,
    forceReconnect: null,
    hasData: true,
    asOf: null
  })
  if (!banner) {
    return null
  }
  return (
    <HostOfflineBanner
      hostName={props.hostName}
      offline={banner.offline}
      asOf={null}
      onRetry={banner.retry}
    />
  )
}
