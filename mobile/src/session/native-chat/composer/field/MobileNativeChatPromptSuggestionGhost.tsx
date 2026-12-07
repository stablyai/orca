import { Text, View, type ViewStyle } from 'react-native'
import Animated, { type AnimatedStyle } from 'react-native-reanimated'
import { ChevronsRight } from 'lucide-react-native'
import {
  COMPOSER_LINE_HEIGHT,
  COMPOSER_TEXT_SIZE,
  MESSAGE_PADDING_HORIZONTAL,
  MESSAGE_PADDING_VERTICAL
} from '../../../../components/composer-input/composer-input-styles'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

const EXPANDED_SUGGESTION_MAX_LINES = 3

/**
 * Muted inline ghost text for the next-message suggestion, paired with a quiet swipe-right cue.
 * Matches `composerInputStyles.messageText` padding and line height so accepting causes zero jump.
 */
export function MobileNativeChatPromptSuggestionGhost({
  suggestion,
  collapsed,
  textStyle,
  hintStyle,
  onMeasureHeight
}: {
  suggestion: string
  collapsed: boolean
  textStyle: AnimatedStyle<ViewStyle>
  hintStyle: AnimatedStyle<ViewStyle>
  onMeasureHeight?: (height: number) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  return (
    <View
      pointerEvents="none"
      aria-hidden
      style={styles.overlay}
      onLayout={
        collapsed || !onMeasureHeight
          ? undefined
          : (event) => onMeasureHeight(Math.ceil(event.nativeEvent.layout.height))
      }
      testID="native-chat-prompt-suggestion-ghost"
    >
      <Animated.View
        style={[styles.row, collapsed ? styles.rowCollapsed : styles.rowExpanded, textStyle]}
      >
        <Text
          numberOfLines={collapsed ? 1 : EXPANDED_SUGGESTION_MAX_LINES}
          ellipsizeMode="tail"
          style={styles.text}
        >
          {suggestion}
        </Text>
        <Animated.View style={[styles.hint, !collapsed && styles.hintExpanded, hintStyle]}>
          <ChevronsRight size={14} color={colors.textMuted} strokeWidth={2} />
        </Animated.View>
      </Animated.View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    overflow: 'hidden'
  },
  row: {
    flexDirection: 'row',
    gap: spacing.xs,
    paddingHorizontal: MESSAGE_PADDING_HORIZONTAL,
    paddingVertical: MESSAGE_PADDING_VERTICAL
  },
  rowCollapsed: {
    alignItems: 'center'
  },
  rowExpanded: {
    alignItems: 'flex-start'
  },
  text: {
    flex: 1,
    minWidth: 0,
    fontSize: COMPOSER_TEXT_SIZE,
    lineHeight: COMPOSER_LINE_HEIGHT,
    color: colors.textMuted
  },
  hint: {
    flexShrink: 0,
    justifyContent: 'center'
  },
  hintExpanded: {
    height: COMPOSER_LINE_HEIGHT
  }
}))
