import { CircleAlert, WifiOff } from 'lucide-react-native'
import { View } from 'react-native'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { MobileThreadsEmpty } from '../../home/tabs/MobileThreadsEmpty'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import {
  isComputerOff,
  isConnectionOutage,
  verdictDisplayLabel,
  type ConnectionVerdict
} from '../../transport/connection/connection-health'

export function HostSessionsEmptyState({
  catalogError,
  anyRead,
  offline,
  connectionVerdict,
  redialing,
  onReconnect,
  onRetry,
  query,
  anyLive,
  awaiting,
  filtered,
  onClearFilters,
  bottomInset
}: {
  catalogError: string | null
  anyRead: boolean
  offline: boolean
  connectionVerdict: ConnectionVerdict
  redialing: boolean
  onReconnect: () => void
  onRetry: () => void
  query: string
  anyLive: boolean
  awaiting: boolean
  filtered: boolean
  onClearFilters: () => void
  bottomInset: number
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  if (catalogError !== null && !anyRead) {
    return (
      <MobileStateView
        icon={CircleAlert}
        title={t('worktree.hostWorkspaceListStates.loadFailed', 'Couldn’t load workspaces')}
        details={catalogError}
        action={{ label: t('common.retry', 'Retry'), onPress: onRetry }}
        bottomInset={bottomInset}
      />
    )
  }
  if (offline && !anyRead) {
    return (
      <MobileStateView
        icon={WifiOff}
        title={
          isComputerOff(connectionVerdict)
            ? t('worktree.hostWorkspaceListStates.computerOffline', 'This computer is offline')
            : verdictDisplayLabel(connectionVerdict, t)
        }
        message={
          (isConnectionOutage(connectionVerdict) ? connectionVerdict.detail : undefined) ??
          t(
            'worktree.hostWorkspaceListStates.checkHost',
            'Check that your computer is awake and Orca is running'
          )
        }
        action={{
          label: redialing
            ? t('connection.connectionHealth.connecting', 'Connecting…')
            : t('common.offline.reconnect', 'Reconnect'),
          onPress: onReconnect,
          disabled: redialing
        }}
        bottomInset={bottomInset}
      />
    )
  }
  return (
    <View style={styles.content}>
      <MobileThreadsEmpty
        query={query}
        paired
        anyLive={anyLive}
        anyRead={anyRead}
        awaiting={awaiting}
        filtered={filtered}
        onClearFilters={onClearFilters}
      />
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  content: { paddingHorizontal: spacing.lg }
}))
