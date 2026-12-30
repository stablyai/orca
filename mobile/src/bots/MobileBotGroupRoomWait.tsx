import {
  MobileLoadErrorState,
  MobileOfflineState,
  MobileStateView
} from '../components/feedback/MobileStateView'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { MobileNativeChatHostOutage } from '../session/native-chat/status/mobile-native-chat-host-outage'
import { botErrorText } from './core/bot-failure-message'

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
    return <MobileOfflineState hostName={hostName} onReconnect={outage.onReconnect} />
  }
  return failure ? (
    <MobileLoadErrorState error={botErrorText(failure.error)} onRetry={onRetry} />
  ) : (
    <MobileStateView loading title={t('common.loading', 'Loading…')} />
  )
}
