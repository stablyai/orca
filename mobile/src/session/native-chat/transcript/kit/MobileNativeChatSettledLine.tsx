// What a card leaves once it's answered, and what the bot did on its own: one line that needs nothing.
import type { ReactNode } from 'react'
import { Check, X } from 'lucide-react-native'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from './MobileNativeChatNotificationRow'

export function MobileNativeChatSettledLine({
  icon,
  declined = false,
  label,
  detail,
  action,
  wraps = false,
  onPress,
  accessibilityLabel,
  fontScale,
  testID
}: {
  /** A logo or glyph at NOTIFICATION_MARK size; none draws a check. */
  icon?: ReactNode
  /** Turned down rather than done. */
  declined?: boolean
  label: string
  detail?: string | null
  /** One quiet action at the end of the line. */
  action?: { label: string; onPress: () => void } | null
  /** Wraps onto extra lines instead of cutting the detail short. */
  wraps?: boolean
  /** Opens the full story, or the choice again. */
  onPress?: () => void
  accessibilityLabel?: string
  fontScale: number
  testID?: string
}): React.JSX.Element {
  const colors = useMobileColors()
  const Mark = declined ? X : Check
  return (
    <MobileNativeChatNotificationRow
      leading={icon ?? <Mark size={NOTIFICATION_MARK} strokeWidth={2} color={colors.textMuted} />}
      title={label}
      preview={detail}
      action={action}
      wraps={wraps}
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      fontScale={fontScale}
      testID={testID}
    />
  )
}
