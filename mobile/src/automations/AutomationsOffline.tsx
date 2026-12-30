import { MobileOfflineState } from '../components/host-connection/MobileOfflineState'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useClientState } from '../query/host-mutation'
import {
  useHostConnectionInputs,
  useHostScreenConnection
} from '../transport/connection/client-context-connection-metrics'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { unreadRunsLine } from './AutomationRunList'

/** The computer is out for good, not only dialing: a list that never loaded offers a way back instead of a spinner. */
export function useAutomationsAway(
  client: RpcClient | null,
  hostId: string,
  catalog: { connected: boolean; loaded: boolean }
): boolean {
  const { waiting } = useHostScreenConnection(
    useClientState(client),
    useHostConnectionInputs(hostId),
    useMobileTranslation(),
    catalog.loaded ? undefined : hostId
  )
  return client !== null && !catalog.connected && !waiting
}

export function AutomationsOfflineState({ hostName, runs }: { hostName: string; runs: boolean }) {
  const t = useMobileTranslation()
  return (
    <MobileOfflineState
      hostName={hostName}
      message={runs && hostName ? unreadRunsLine(hostName, t) : undefined}
    />
  )
}
