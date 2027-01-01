import { useContext } from 'react'
import { Pressable, Text } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { pressedStyle, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { scaledType, TRANSCRIPT_CHEVRON_SIZE } from '../messages/mobile-native-chat-message-styles'
import { DisclosureChevron } from '../../../../components/list/DisclosureChevron'
import { MobileNativeChatLeaveTailContext } from '../viewport/mobile-native-chat-leave-tail-context'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

/** A notice's one-line summary that opens its details. */
export function MobileNativeChatNoticeDisclosure({
  summary,
  expanded,
  fontScale,
  onPress,
  onLongPress
}: {
  summary: string
  expanded: boolean
  fontScale: number
  onPress: () => void
  onLongPress?: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const leaveTail = useContext(MobileNativeChatLeaveTailContext)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={summary}
      aria-expanded={expanded}
      onPress={() => {
        leaveTail?.(!expanded)
        onPress()
      }}
      onLongPress={onLongPress}
      style={({ pressed }) => [styles.disclosure, pressed && pressedStyle]}
    >
      <Text
        selectable={INLINE_TEXT_SELECTION}
        numberOfLines={1}
        style={[styles.faint, scaledType(typography.bodySize, fontScale), styles.summary]}
      >
        {summary}
      </Text>
      <DisclosureChevron expanded={expanded} collapsedDeg={0} expandedDeg={90}>
        <ChevronRight size={TRANSCRIPT_CHEVRON_SIZE * fontScale} color={colors.textMuted} />
      </DisclosureChevron>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  disclosure: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm
  },
  faint: {
    color: colors.textMuted
  },
  summary: {
    flex: 1
  }
}))
