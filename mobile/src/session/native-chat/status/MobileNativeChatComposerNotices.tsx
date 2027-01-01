import { useContext } from 'react'
import { View } from 'react-native'
import { AlertCircle, Clock, CloudOff, Pause } from 'lucide-react-native'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { Presence } from '../../../components/motion/AutoHeight'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileNativeChatInputLockReason } from '../MobileNativeChatView'
import { useNativeChatFontScale } from '../preferences/native-chat-text-settings'
import { MobileNativeChatNoticeRow } from '../transcript/notices/MobileNativeChatNoticeRow'
import { useMobileNativeChatOfferedLimitRow } from '../transcript/notices/MobileNativeChatUsageLimitStatus'
import { MobileBotPausedContext } from '../use-mobile-paused-bot'
import type { MobileNativeChatHostOutage } from './mobile-native-chat-host-outage'
import {
  MobileNativeChatStateCard,
  MobileNativeChatStateDockContext
} from './MobileNativeChatStateCard'

const NO_MESSAGES: readonly NativeChatMessage[] = []

/** The one thing the chat says above its message box, the first that applies. */
export function MobileNativeChatComposerNotices({
  lockReason,
  waitingText,
  hostOutage,
  messages = NO_MESSAGES,
  startFailure = null,
  error = null,
  onDismissError,
  onSendAgain
}: {
  lockReason: MobileNativeChatInputLockReason | null
  waitingText?: string
  hostOutage: MobileNativeChatHostOutage | null
  messages?: readonly NativeChatMessage[]
  startFailure?: NativeChatMessage | null
  error?: string | null
  onDismissError?: () => void
  /** Sends the draft a failed send handed back. */
  onSendAgain?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const fontScale = useNativeChatFontScale()
  const pausedBot = useContext(MobileBotPausedContext)
  const offeredLimit = useMobileNativeChatOfferedLimitRow(messages)
  const outage =
    lockReason === 'disconnected' || lockReason === 'unreachable' || hostOutage?.holdsSends
      ? hostOutage
      : null
  const row = startFailure ?? offeredLimit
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
  ) : pausedBot ? (
    <MobileNativeChatStateCard
      icon={Pause}
      text={t('chat.stateCard.paused', '{{bot}} takes no messages until you resume it.', {
        bot: pausedBot.name
      })}
      actions={[{ label: t('bots.webhooks.resume', 'Resume'), onPress: pausedBot.resume }]}
    />
  ) : row ? (
    <MobileNativeChatNoticeRow blocks={row.blocks} cardId={row.id} fontScale={fontScale} />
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
