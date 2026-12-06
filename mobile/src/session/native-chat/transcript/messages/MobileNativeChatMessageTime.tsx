import { memo } from 'react'
import { useMobileMessageTime } from './use-mobile-message-time'
import { Text } from '../../../../ui/components/Text'
import { zoomedText } from './mobile-native-chat-message-styles'

const TABULAR = { fontVariant: ['tabular-nums'] } as const

/** A message's time as drawn ("2:10 PM", or with its day once it is older) and in full. */
export function useMobileNativeChatMessageTimeLabel(
  timestamp: number | null | undefined
): { short: string; full: string } | null {
  // A row with no time, such as waiting agent mail, keeps no clock running.
  const time = useMobileMessageTime(timestamp != null)
  if (timestamp == null) {
    return null
  }
  const short = time.label(timestamp)
  return short ? { short, full: time.full(timestamp) } : null
}

export const MobileNativeChatMessageTime = memo(function MobileNativeChatMessageTime({
  timestamp,
  fontScale
}: {
  timestamp: number | null | undefined
  fontScale: number
}): React.JSX.Element | null {
  const time = useMobileNativeChatMessageTimeLabel(timestamp)
  if (!time) {
    return null
  }
  return (
    <Text
      variant="caption"
      tone="muted"
      style={[TABULAR, zoomedText('caption', fontScale)]}
      accessibilityLabel={time.full}
    >
      {time.short}
    </Text>
  )
})
