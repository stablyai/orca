// The line at the end of an item's Activity on the phone: what an In progress item waits for, or what a
// Waiting one waits on, where the desktop has its card.
import type { ReactNode } from 'react'
import { Text, View } from 'react-native'
import type { BotItem, BotItemNow } from '#shared/bots/items/bot-items'
import { botItemNowText } from '#shared/bots/items/bot-item-now'
import { AgentStateDot } from '../../agents/presentation/AgentStateDot'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileMessageTime } from '../../session/native-chat/transcript/messages/use-mobile-message-time'
import { useThemedStyles } from '../../theme/themed-styles'
import { styles as stylesSheet } from './mobile-bot-item-activity-styles'
import { MobileBotItemStatusIcon } from './MobileBotItemStatusIcon'

function LastLine({
  icon,
  children,
  at
}: {
  icon: ReactNode
  children: ReactNode
  at?: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const time = useMobileMessageTime()
  return (
    <View style={styles.event} testID="bot-item-now">
      <View style={styles.eventIcon}>{icon}</View>
      <View style={styles.eventBody}>
        <Text style={styles.line}>{children}</Text>
      </View>
      {at === undefined ? null : (
        <Text style={styles.meta} accessibilityLabel={time.full(at)}>
          {time.label(at)}
        </Text>
      )}
    </View>
  )
}

export function MobileBotItemNowLine({ now }: { now: BotItemNow }): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <LastLine icon={<AgentStateDot state="idle" decorative />}>{botItemNowText(now, t)}</LastLine>
  )
}

export function MobileBotItemWaitLine({
  wait
}: {
  wait: NonNullable<BotItem['wait']>
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <LastLine icon={<MobileBotItemStatusIcon status="waiting" />} at={wait.at}>
      <Text style={styles.actor}>{t('bots.items.activity.waitingOn', 'Waiting on')}</Text>
      {`\n${wait.text}`}
    </LastLine>
  )
}
