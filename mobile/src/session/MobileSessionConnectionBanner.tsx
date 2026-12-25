import { memo } from 'react'
import { StyleSheet, View } from 'react-native'
import { StatusDot } from '../components/feedback/StatusDot'
import { HostRouteNoticeBanner } from '../components/host-connection/HostRouteNoticeBanner'
import { Presence } from '../components/motion/AutoHeight'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { MobileSessionController } from './use-mobile-session-controller'

const styles = StyleSheet.create({
  // Overlay below the header so showing or hiding the banner never changes content height or refits a terminal.
  overlay: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 20 }
})

export type MobileSessionConnectionBannerController = Pick<
  MobileSessionController,
  | 'connectionEscalated'
  | 'showConnectionRetry'
  | 'presentedConnState'
  | 'hostRequestStalled'
  | 'hostId'
  | 'forceReconnectHost'
  | 'showOfflineState'
  | 'statusDot'
  | 'connectionStatusLabel'
  | 'terminalSummary'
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
    (c.connectionEscalated || c.showConnectionRetry || c.presentedConnState === 'disconnected')
  const stalled = !connectionIssue && c.hostRequestStalled
  const action =
    c.hostId && c.forceReconnectHost && escalatedOutage && c.showConnectionRetry
      ? { label: t('common.retry', 'Retry'), onPress: () => void c.forceReconnectHost?.(c.hostId!) }
      : undefined
  return (
    <View pointerEvents="box-none" style={styles.overlay}>
      <Presence animateHeight={false}>
        {!c.showOfflineState && (escalatedOutage || stalled) && (
          <HostRouteNoticeBanner
            leading={
              <StatusDot
                state={stalled ? 'reconnecting' : c.statusDot.state}
                verdict={stalled ? undefined : c.statusDot.verdict}
              />
            }
            message={
              stalled
                ? t('common.waitingForHost', 'Waiting for host…')
                : (c.connectionStatusLabel ?? c.terminalSummary)
            }
            tone={escalatedOutage && c.connectionEscalated ? 'failure' : 'notice'}
            action={action}
          />
        )}
      </Presence>
    </View>
  )
})
