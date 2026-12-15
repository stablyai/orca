import { memo } from 'react'
import { Text } from 'react-native'
import { useMobileMessageTime } from './use-mobile-message-time'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { chatMetaType } from './mobile-native-chat-message-styles'

/** A message's time as drawn ("2:10 PM", or with its day once it is older) and in full; `dayOnly` drops the clock from older days. */
export function useMobileNativeChatMessageTimeLabel(
  timestamp: number | null | undefined,
  dayOnly = false
): { short: string; full: string } | null {
  // A row with no time, such as waiting agent mail, keeps no clock running.
  const time = useMobileMessageTime(timestamp != null)
  if (timestamp == null) {
    return null
  }
  const short = dayOnly ? time.compact(timestamp) : time.label(timestamp)
  return short ? { short, full: time.full(timestamp) } : null
}

export const MobileNativeChatMessageTime = memo(function MobileNativeChatMessageTime({
  timestamp,
  fontScale
}: {
  timestamp: number | null | undefined
  fontScale: number
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const time = useMobileNativeChatMessageTimeLabel(timestamp)
  if (!time) {
    return null
  }
  return (
    <Text style={[styles.time, chatMetaType(fontScale)]} accessibilityLabel={time.full}>
      {time.short}
    </Text>
  )
})

const stylesSheet = themedStyleSheet((colors) => ({
  time: {
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  }
}))
