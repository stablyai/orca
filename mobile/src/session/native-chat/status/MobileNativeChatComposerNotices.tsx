import { useContext, type ReactNode } from 'react'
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
  MobileNativeChatStateCardTakenContext,
  MobileNativeChatStateDockContext
} from './MobileNativeChatStateCard'

type Notices = {
  lockReason: MobileNativeChatInputLockReason | null
  waitingText?: string
  hostOutage: MobileNativeChatHostOutage | null
  startFailure?: NativeChatMessage | null
}

/** The outage the card says: one that leaves the message box as it is isn't shown. */
function shownOutage({ lockReason, hostOutage }: Notices): MobileNativeChatHostOutage | null {
  return lockReason === 'disconnected' || lockReason === 'unreachable' || hostOutage?.holdsSends
    ? hostOutage
    : null
}

/** Tells the chat's usage limit whether a state that goes before it has the card. */
export function MobileNativeChatStateCardTurn({
  children,
  ...notices
}: Notices & { children: ReactNode }): React.JSX.Element {
  const pausedBot = useContext(MobileBotPausedContext)
  const taken =
    shownOutage(notices) !== null ||
    (notices.lockReason === 'waiting' && Boolean(notices.waitingText)) ||
    pausedBot !== null ||
    Boolean(notices.startFailure)
  return (
    <MobileNativeChatStateCardTakenContext value={taken}>
      {children}
    </MobileNativeChatStateCardTakenContext>
  )
}

const NO_MESSAGES: readonly NativeChatMessage[] = []

/** The one thing the chat says above its message box, the first that applies. */
export function MobileNativeChatComposerNotices({
  messages = NO_MESSAGES,
  error = null,
  onDismissError,
  onSendAgain,
  ...notices
}: Notices & {
  messages?: readonly NativeChatMessage[]
  error?: string | null
  onDismissError?: () => void
  /** Sends the draft a failed send handed back. */
  onSendAgain?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const fontScale = useNativeChatFontScale()
  const pausedBot = useContext(MobileBotPausedContext)
  const offeredLimit = useMobileNativeChatOfferedLimitRow(messages)
  const { lockReason, waitingText } = notices
  const outage = shownOutage(notices)
  const row = notices.startFailure ?? offeredLimit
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
