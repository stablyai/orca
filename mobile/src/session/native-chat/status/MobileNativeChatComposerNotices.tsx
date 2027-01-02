import { useContext, useEffect } from 'react'
import { View } from 'react-native'
import { AlertCircle, Clock, CloudOff, Pause, Terminal } from 'lucide-react-native'
import { Presence } from '../../../components/motion/AutoHeight'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useNativeChatFontScale } from '../preferences/native-chat-text-settings'
import { MobileNativeChatNoticeRow } from '../transcript/notices/MobileNativeChatNoticeRow'
import type { MobileNativeChatSendAgain } from '../composer/delivery/use-mobile-native-chat-send-again'
import { MobileNativeChatShownStateContext } from './MobileNativeChatStateProvider'
import type { MobileNativeChatAgentNoticeAction } from './mobile-native-chat-agent-presence-copy'
import {
  MobileNativeChatDockedContext,
  MobileNativeChatStateCard
} from './MobileNativeChatStateCard'

/** The card above the message box, for the state its provider picked. */
export function MobileNativeChatComposerNotices({
  onDismissError,
  sendAgain,
  onCoverError
}: {
  onDismissError?: () => void
  /** Sends the message that failed once more. */
  sendAgain?: MobileNativeChatSendAgain
  /** Whether another state has the card, until which the error waits. */
  onCoverError?: (covered: boolean) => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const fontScale = useNativeChatFontScale()
  const { state, outage, waitingText, agentNotice, pausedBot, startFailure, limitRow, error } =
    useContext(MobileNativeChatShownStateContext)
  const row = state === 'startFailed' ? startFailure : state === 'limit' ? limitRow : null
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
            ) : state === 'agent' && agentNotice ? (
              <MobileNativeChatStateCard
                icon={Terminal}
                text={agentNotice.text}
                actions={mainActionFirst(agentNotice.actions)}
              />
            ) : state === 'paused' && pausedBot ? (
              <MobileNativeChatStateCard
                icon={Pause}
                text={t('chat.stateCard.paused', '{{bot}} takes no messages until you resume it.', {
                  bot: pausedBot.name
                })}
                actions={[
                  { label: t('bots.webhooks.resume', 'Resume'), onPress: pausedBot.resume }
                ]}
              />
            ) : row ? (
              <MobileNativeChatNoticeRow
                blocks={row.blocks}
                cardId={row.id}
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

/** The card fills its first button, so the notice's main action goes first. */
function mainActionFirst(
  actions: readonly MobileNativeChatAgentNoticeAction[]
): MobileNativeChatAgentNoticeAction[] {
  return [...actions.filter((a) => a.primary), ...actions.filter((a) => !a.primary)]
}
