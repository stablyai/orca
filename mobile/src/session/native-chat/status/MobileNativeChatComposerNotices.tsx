import { View } from 'react-native'
import { AlertCircle, Clock, CloudOff } from 'lucide-react-native'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { Presence } from '../../../components/motion/AutoHeight'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileNativeChatInputLockReason } from '../MobileNativeChatView'
import { useNativeChatFontScale } from '../preferences/native-chat-text-settings'
import { MobileNativeChatNoticeRow } from '../transcript/notices/MobileNativeChatNoticeRow'
import type { MobileNativeChatHostOutage } from './mobile-native-chat-host-outage'
import {
  MobileNativeChatStateCard,
  MobileNativeChatStateDockContext
} from './MobileNativeChatStateCard'

/** The one thing the chat says above its message box, the first that applies. */
export function MobileNativeChatComposerNotices({
  lockReason,
  waitingText,
  hostOutage,
  startFailure = null,
  error = null,
  onDismissError,
  onSendAgain
}: {
  lockReason: MobileNativeChatInputLockReason | null
  waitingText?: string
  hostOutage: MobileNativeChatHostOutage | null
  startFailure?: NativeChatMessage | null
  error?: string | null
  onDismissError?: () => void
  /** Sends the draft a failed send handed back. */
  onSendAgain?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const fontScale = useNativeChatFontScale()
  const outage =
    lockReason === 'disconnected' || lockReason === 'unreachable' || hostOutage?.holdsSends
      ? hostOutage
      : null
  const card = outage ? (
    <MobileNativeChatStateCard
      icon={outage.icon ?? CloudOff}
      text={outage.text}
      actions={
        outage.action
          ? [outage.action]
          : outage.onReconnect && [
              { label: t('common.offline.reconnect', 'Reconnect'), onPress: outage.onReconnect }
            ]
      }
    />
  ) : lockReason === 'waiting' && waitingText ? (
    <MobileNativeChatStateCard icon={Clock} text={waitingText} />
  ) : startFailure ? (
    <MobileNativeChatNoticeRow
      blocks={startFailure.blocks}
      cardId={startFailure.id}
      fontScale={fontScale}
    />
  ) : error ? (
    <MobileNativeChatStateCard
      icon={AlertCircle}
      text={error}
      actions={
        onSendAgain && [{ label: t('chat.install.tryAgain', 'Try again'), onPress: onSendAgain }]
      }
    />
  ) : null
  // Always mounted: a live region must exist before its text changes.
  return (
    <View
      accessibilityRole={error ? 'alert' : undefined}
      accessibilityLiveRegion={error ? 'assertive' : 'polite'}
    >
      <Presence>
        {card && (
          <MobileNativeChatStateDockContext value={{ error, onDismissError }}>
            {card}
          </MobileNativeChatStateDockContext>
        )}
      </Presence>
    </View>
  )
}
