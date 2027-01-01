import { MobileLoadErrorState, MobileStateView } from '../components/feedback/MobileStateView'
import { MobileOfflineState } from '../components/host-connection/MobileOfflineState'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { MobileNativeChatHostOutage } from '../session/native-chat/status/mobile-native-chat-host-outage'
import { botFailureMessage } from './core/bot-failure-message'

/** A room with nothing to show yet: its computer is away, its read failed, or it is still being read. */
export function MobileBotGroupRoomWait({
  outage,
  hostName,
  failure,
  onRetry
}: {
  outage: MobileNativeChatHostOutage | null
  hostName: string
  failure: { error: unknown } | null
  onRetry: () => void
}) {
  const t = useMobileTranslation()
  if (outage) {
    return (
      <MobileOfflineState
        hostName={hostName}
        message={outage.text}
        onReconnect={outage.onReconnect}
      />
    )
  }
  return failure ? (
    <MobileLoadErrorState
      error={botFailureMessage(failure.error) ?? failure.error}
      onRetry={onRetry}
    />
  ) : (
    <MobileStateView loading title={t('common.loading', 'Loading…')} onRetry={onRetry} />
  )
}
