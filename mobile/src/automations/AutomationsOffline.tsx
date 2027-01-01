import { MobileOfflineState } from '../components/host-connection/MobileOfflineState'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  useHostConnectionInputs,
  useHostScreenConnection
} from '../transport/connection/client-context-connection-metrics'
import { useHostClient } from '../transport/connection/host-client-hooks'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { unreadRunsLine } from './AutomationRunList'

/** Who is out for good, not only dialing: the computer, or a server behind it while the computer answers. */
export function useAutomationsAway(
  host: { hostId: string; client: RpcClient | null; server: boolean; serverDown: boolean },
  catalog: { connected: boolean; loaded: boolean }
): 'computer' | 'server' | null {
  const { hostId, client, server, serverDown } = host
  const { state } = useHostClient(hostId)
  const { waiting } = useHostScreenConnection(
    state,
    useHostConnectionInputs(hostId),
    useMobileTranslation(),
    catalog.loaded ? undefined : hostId
  )
  if (catalog.connected || waiting) {
    return null
  }
  if (server && state === 'connected') {
    return client || serverDown ? 'server' : null
  }
  return client || server ? 'computer' : null
}

/** A list that never loaded offers a way back instead of a spinner. */
export function AutomationsOfflineState({
  away,
  hostName,
  runs
}: {
  away: 'computer' | 'server'
  hostName: string
  runs: boolean
}) {
  const t = useMobileTranslation()
  return (
    <MobileOfflineState
      hostName={hostName}
      message={runs && hostName ? unreadRunsLine(hostName, t) : undefined}
      onReconnect={away === 'server' ? null : undefined}
    />
  )
}
