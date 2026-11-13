import { Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { pressedStyle, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { toolStylesSheet } from '../tool-results/mobile-native-chat-tool-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

/** A notice's one-line summary that opens its details. */
export function MobileNativeChatNoticeDisclosure({
  summary,
  expanded,
  fontScale,
  onPress,
  onLongPress,
  style
}: {
  summary: string
  expanded: boolean
  fontScale: number
  onPress: () => void
  onLongPress?: () => void
  style?: StyleProp<ViewStyle>
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const toolStyles = useThemedStyles(toolStylesSheet)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={summary}
      aria-expanded={expanded}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [styles.disclosure, style, pressed && pressedStyle]}
    >
      <Text
        selectable={INLINE_TEXT_SELECTION}
        numberOfLines={1}
        style={[styles.faint, scaledType(typography.bodySize, fontScale), styles.summary]}
      >
        {summary}
      </Text>
      <View style={expanded ? toolStyles.caretOpen : undefined}>
        <ChevronRight size={16 * fontScale} color={colors.textMuted} />
      </View>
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
