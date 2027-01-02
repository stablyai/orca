import { useLocalSearchParams } from 'expo-router'
import { WifiOff } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { firstParam } from '../../navigation/route-param-reader'
import { useHostConnectionInputs } from '../../transport/connection/client-context-connection-metrics'
import { classifyConnection } from '../../transport/connection/connection-health'
import { useForceReconnect } from '../../transport/connection/host-client-hooks'
import { useWorkspaceClient } from '../../worktree/execution-hosts/use-workspace-client'
import { useWorkspaceHostName } from '../../worktree/execution-hosts/use-workspace-host-name'
import { MobileStateView } from '../feedback/MobileStateView'
import { MobilePairingRefusedState } from './MobilePairingRefusedState'
import { useRedial } from './use-redial'

/** The computer is unreachable and the screen has nothing to show: say so and offer a reconnect. */
export function MobileOfflineState({
  hostName,
  title,
  message,
  onReconnect,
  bottomInset
}: {
  /** By default the computer this route is on. */
  hostName?: string | null
  title?: string
  /** Replaces the default advice, e.g. with when the stored data around this state was read. */
  message?: string
  /** By default redials this route's computer, unless only a server behind it is out; null for one the phone can't dial. */
  onReconnect?: (() => void) | null
  bottomInset?: number
}) {
  const t = useMobileTranslation()
  const hostId = firstParam(useLocalSearchParams<{ hostId?: string | string[] }>().hostId)
  const { pairedHostState, workspaceServer } = useWorkspaceClient(hostId)
  const inputs = useHostConnectionInputs(hostId)
  const routeHostName = useWorkspaceHostName(hostId)
  const forceReconnect = useForceReconnect()
  const serverOnly = workspaceServer !== undefined && pairedHostState === 'connected'
  const reconnect =
    onReconnect === undefined && !serverOnly ? () => void forceReconnect(hostId) : onReconnect
  const { redialing, redial } = useRedial(reconnect ?? null)
  // Waiting never ends a refusal; only pairing again does.
  if (classifyConnection({ state: pairedHostState, ...inputs }, t).kind === 'auth-failed') {
    return <MobilePairingRefusedState hostId={hostId} bottomInset={bottomInset} />
  }
  const host = hostName || routeHostName
  return (
    <MobileStateView
      icon={WifiOff}
      title={
        title ??
        (host
          ? t('common.offline.waitingFor', 'Waiting for {{host}}', { host })
          : t('common.offline.waiting', 'Waiting for your computer'))
      }
      message={
        message ??
        t(
          'worktree.hostWorkspaceListStates.checkHost',
          'Check that your computer is awake and Orca is running'
        )
      }
      action={
        reconnect
          ? {
              label: redialing
                ? t('connection.connectionHealth.connecting', 'Connecting…')
                : t('common.offline.reconnect', 'Reconnect'),
              onPress: redial,
              disabled: redialing
            }
          : null
      }
      bottomInset={bottomInset}
    />
  )
}
