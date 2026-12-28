import type { MobileSessionGroups } from './mobile-session-groups'
import { memo } from 'react'
import { StyleSheet, View } from 'react-native'
import { StatusDot } from '../components/feedback/StatusDot'
import { HostRouteNoticeBanner } from '../components/host-connection/HostRouteNoticeBanner'
import { formatOfflineAsOfTime } from '../components/host-connection/offline-as-of-time'
import { Presence } from '../components/motion/AutoHeight'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { isConnectionOutage } from '../transport/connection/connection-health'

const styles = StyleSheet.create({
  // Overlay below the header so showing or hiding the banner never changes content height or refits a terminal.
  overlay: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 20 }
})

export type MobileSessionConnectionBannerController = Pick<
  MobileSessionGroups,
  'hostDetails' | 'nativeChat' | 'presentation'
>

/** Overlaid below the session header, for what its status line doesn't say: a stalled read, or how old a stored chat is. */
export const MobileSessionConnectionBanner = memo(function MobileSessionConnectionBanner({
  controller: { hostDetails, nativeChat, presentation },
  connectionIssue
}: {
  controller: MobileSessionConnectionBannerController
  connectionIssue: boolean
}) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const { connectionVerdict: verdict } = presentation
  const stalled = !connectionIssue && presentation.hostRequestStalled
  // Another cause has its own words in the header, which "offline" would contradict.
  const offline =
    isConnectionOutage(verdict) && (verdict.relay === undefined || verdict.relay === 'host-offline')
  const savedAt = nativeChat.showNativeChat
    ? nativeChat.nativeChatController.nativeChatSession.savedAt
    : null
  const message = stalled
    ? t('common.waitingForHost', 'Waiting for host…')
    : connectionIssue && offline && savedAt != null
      ? t('chat.hostOutage.offlineAsOf', '{{host}} is offline · as of {{time}}', {
          host: hostDetails.hostName,
          time: formatOfflineAsOfTime(savedAt, t, locale)
        })
      : null
  return (
    <View pointerEvents="box-none" style={styles.overlay}>
      <Presence animateHeight={false}>
        {!presentation.showOfflineState && message !== null && (
          <HostRouteNoticeBanner
            leading={stalled ? <StatusDot state="reconnecting" /> : undefined}
            message={message}
          />
        )}
      </Presence>
    </View>
  )
})
