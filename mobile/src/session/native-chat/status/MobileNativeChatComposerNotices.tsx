import { useEffect } from 'react'
import { View } from 'react-native'
import { AlertCircle, Clock, CloudOff } from 'lucide-react-native'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { Presence } from '../../../components/motion/AutoHeight'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileNativeChatInputLockReason } from '../MobileNativeChatView'
import { useNativeChatFontScale } from '../preferences/native-chat-text-settings'
import { MobileNativeChatNoticeRow } from '../transcript/notices/MobileNativeChatNoticeRow'
import type { MobileNativeChatSendAgain } from '../composer/delivery/use-mobile-native-chat-send-again'
import type { MobileNativeChatHostOutage } from './mobile-native-chat-host-outage'
import { pickMobileNativeChatState } from './mobile-native-chat-state'
import {
  MobileNativeChatDockedContext,
  MobileNativeChatStateCard
} from './MobileNativeChatStateCard'

/** The one thing the chat says above its message box. */
export function MobileNativeChatComposerNotices({
  lockReason,
  waitingText = '',
  hostOutage,
  startFailure = null,
  error = null,
  onDismissError,
  sendAgain,
  onCoverError
}: {
  lockReason: MobileNativeChatInputLockReason | null
  waitingText?: string
  hostOutage: MobileNativeChatHostOutage | null
  startFailure?: NativeChatMessage | null
  error?: string | null
  onDismissError?: () => void
  /** Sends the message that failed once more. */
  sendAgain?: MobileNativeChatSendAgain
  /** Whether another state has the card, until which the error waits. */
  onCoverError?: (covered: boolean) => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const fontScale = useNativeChatFontScale()
  const outage =
    lockReason === 'disconnected' || lockReason === 'unreachable' || hostOutage?.holdsSends
      ? hostOutage
      : null
  const state = pickMobileNativeChatState({
    outage: outage !== null,
    waiting: lockReason === 'waiting' && waitingText !== '',
    startFailed: startFailure !== null,
    notSent: error !== null
  })
  const covered = error !== null && state !== 'notSent'
  useEffect(() => {
    if (!covered) {
      return
    }
    onCoverError?.(true)
    return () => onCoverError?.(false)
  }, [onCoverError, covered])
  // Always mounted: a live region must exist before its text changes.
  return (
    <View
      testID="native-chat-state"
      accessibilityRole={state === 'notSent' ? 'alert' : undefined}
      accessibilityLiveRegion={state === 'notSent' ? 'assertive' : 'polite'}
    >
      <Presence>
        {state && (
          <MobileNativeChatDockedContext value>
            {state === 'outage' && outage ? (
              <MobileNativeChatStateCard
                icon={outage.icon ?? CloudOff}
                text={outage.text}
                actions={
                  outage.action
                    ? [outage.action]
                    : outage.onReconnect && [
                        {
                          label: t('common.offline.reconnect', 'Reconnect'),
                          onPress: outage.onReconnect
                        }
                      ]
                }
              />
            ) : state === 'waiting' ? (
              <MobileNativeChatStateCard icon={Clock} text={waitingText} />
            ) : state === 'startFailed' && startFailure ? (
              <MobileNativeChatNoticeRow
                blocks={startFailure.blocks}
                cardId={startFailure.id}
                fontScale={fontScale}
              />
            ) : (
              <MobileNativeChatStateCard
                icon={AlertCircle}
                text={error ?? ''}
                actions={
                  sendAgain && [{ label: t('chat.install.tryAgain', 'Try again'), ...sendAgain }]
                }
                onDismiss={onDismissError}
              />
            )}
          </MobileNativeChatDockedContext>
        )}
      </Presence>
    </View>
  )
}
