import { Pressable, Text, View, type ViewStyle } from 'react-native'
import Animated, { type AnimatedStyle } from 'react-native-reanimated'
import { ChevronsRight } from '../../../../components/icons/app-icons'
import {
  COMPOSER_LINE_HEIGHT,
  COMPOSER_TEXT_SIZE,
  MESSAGE_PADDING_HORIZONTAL,
  MESSAGE_PADDING_VERTICAL
} from '../../../../components/composer-input/composer-input-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { feedback, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

const EXPANDED_SUGGESTION_MAX_LINES = 3

// Matches `composerInputStyles.messageText` padding and line height so accepting causes no jump.
export function MobileNativeChatPromptSuggestionGhost({
  suggestion,
  collapsed,
  textStyle,
  hintStyle,
  onAccept,
  onMeasureHeight
}: {
  suggestion: string
  collapsed: boolean
  textStyle: AnimatedStyle<ViewStyle>
  hintStyle: AnimatedStyle<ViewStyle>
  onAccept: () => void
  onMeasureHeight?: (height: number) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return (
    <View
      pointerEvents="box-none"
      style={styles.overlay}
      testID="native-chat-prompt-suggestion-ghost"
    >
      {/* Keep layout observation attached from mount (RNW skips late onLayout) and measure unclipped height. */}
      <View
        pointerEvents="box-none"
        style={styles.intrinsic}
        onLayout={(event) => onMeasureHeight?.(Math.ceil(event.nativeEvent.layout.height))}
      >
        <Animated.View
          pointerEvents="box-none"
          style={[styles.row, collapsed ? styles.rowCollapsed : styles.rowExpanded, textStyle]}
        >
          <View pointerEvents="none" aria-hidden style={styles.textWrap}>
            <Text
              numberOfLines={collapsed ? 1 : EXPANDED_SUGGESTION_MAX_LINES}
              ellipsizeMode="tail"
              style={styles.text}
            >
              {suggestion}
            </Text>
          </View>
          <Animated.View style={[styles.hint, !collapsed && styles.hintExpanded, hintStyle]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('chat.composer.acceptPromptSuggestion', 'Accept suggestion')}
              hitSlop={8}
              onPress={onAccept}
              style={({ pressed }) => [styles.hintButton, pressed && styles.hintPressed]}
              testID="native-chat-prompt-suggestion-accept"
            >
              <ChevronsRight size={14} color={colors.textMuted} strokeWidth={2} />
            </Pressable>
          </Animated.View>
        </Animated.View>
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    overflow: 'hidden'
  },
  intrinsic: {
    flexShrink: 0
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
  textWrap: {
    flex: 1,
    minWidth: 0
  },
  text: {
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
  },
  hintButton: {
    paddingHorizontal: spacing.xs,
    justifyContent: 'center',
    alignItems: 'center'
  },
  hintPressed: {
    opacity: feedback.pressedOpacity
  }
}))
