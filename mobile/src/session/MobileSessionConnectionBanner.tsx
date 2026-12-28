import type { MobileSessionGroups } from './mobile-session-groups'
import { memo } from 'react'
import { StyleSheet, View } from 'react-native'
import { StatusDot } from '../components/feedback/StatusDot'
import { HostRouteNoticeBanner } from '../components/host-connection/HostRouteNoticeBanner'
import { Presence } from '../components/motion/AutoHeight'
import { isComputerOff } from '../transport/connection/connection-health'
import { useMobileTranslation } from '../i18n/use-mobile-translation'

const styles = StyleSheet.create({
  // Overlay below the header so showing or hiding the banner never changes content height or refits a terminal.
  overlay: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 20 }
})

export type MobileSessionConnectionBannerController = Pick<
  MobileSessionGroups,
  'route' | 'connection' | 'presentation'
>

/** Non-blocking banner overlaid below the session header when a connection issue escalates, goes offline, or active reads stall. */
export const MobileSessionConnectionBanner = memo(function MobileSessionConnectionBanner({
  controller: c,
  connectionIssue
}: {
  controller: MobileSessionConnectionBannerController
  connectionIssue: boolean
}) {
  const t = useMobileTranslation()
  // Plain non-escalated reconnecting already renders inline in MobileSessionHeader; avoid stacking a duplicate row.
  const escalatedOutage =
    connectionIssue &&
    (c.presentation.connectionEscalated ||
      c.presentation.showConnectionRetry ||
      c.presentation.presentedConnState === 'disconnected')
  const stalled = !connectionIssue && c.presentation.hostRequestStalled
  const action =
    c.route.hostId &&
    c.connection.forceReconnectHost &&
    escalatedOutage &&
    c.presentation.showConnectionRetry
      ? {
          label: t('common.retry', 'Retry'),
          onPress: () => void c.connection.forceReconnectHost?.(c.route.hostId!)
        }
      : undefined
  return (
    <View pointerEvents="box-none" style={styles.overlay}>
      <Presence animateHeight={false}>
        {!c.presentation.showOfflineState && (escalatedOutage || stalled) && (
          <HostRouteNoticeBanner
            leading={
              <StatusDot
                state={stalled ? 'reconnecting' : c.presentation.statusDot.state}
                verdict={stalled ? undefined : c.presentation.statusDot.verdict}
              />
            }
            message={
              stalled
                ? t('common.waitingForHost', 'Waiting for host…')
                : (c.presentation.connectionStatusLabel ?? c.presentation.terminalSummary)
            }
            tone={
              escalatedOutage &&
              c.presentation.connectionEscalated &&
              !isComputerOff(c.presentation.statusDot.verdict)
                ? 'failure'
                : 'notice'
            }
            action={action}
          />
        )}
      </Presence>
    </View>
  )
})
