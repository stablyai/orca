import { Pressable, Text, View, type ViewStyle } from 'react-native'
import Animated, { type AnimatedStyle } from 'react-native-reanimated'
import { ChevronsRight } from 'lucide-react-native'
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
const HINT_ICON_SIZE = 14
const HINT_WIDTH = HINT_ICON_SIZE + 2 * spacing.xs
const ACCEPT_TOUCH_TARGET = 44
// On web the press would otherwise blur the field, collapsing the composer before accept refocuses it.
const KEEP_FIELD_FOCUS_PROPS = {
  onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault()
}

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
    <>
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
            <View style={styles.hintSlot} />
          </Animated.View>
        </View>
      </View>
      {/* Outside the clipped overlay so the full 44 pt box sits above the field; RNW ignores hitSlop. */}
      <View style={styles.accept} {...KEEP_FIELD_FOCUS_PROPS}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.composer.acceptPromptSuggestion', 'Accept suggestion')}
          onPress={onAccept}
          style={({ pressed }) => [styles.acceptButton, pressed && styles.hintPressed]}
          testID="native-chat-prompt-suggestion-accept"
        >
          <Animated.View style={textStyle}>
            <Animated.View style={hintStyle}>
              <ChevronsRight size={HINT_ICON_SIZE} color={colors.textMuted} strokeWidth={2} />
            </Animated.View>
          </Animated.View>
        </Pressable>
      </View>
    </>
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
  hintSlot: {
    width: HINT_WIDTH
  },
  // Centred on the first line's hint slot, so the glyph draws where it did before.
  accept: {
    position: 'absolute',
    top: MESSAGE_PADDING_VERTICAL + COMPOSER_LINE_HEIGHT / 2 - ACCEPT_TOUCH_TARGET / 2,
    right: MESSAGE_PADDING_HORIZONTAL + HINT_WIDTH / 2 - ACCEPT_TOUCH_TARGET / 2,
    width: ACCEPT_TOUCH_TARGET,
    height: ACCEPT_TOUCH_TARGET
  },
  acceptButton: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden'
  },
  hintPressed: {
    opacity: feedback.pressedOpacity
  }
}))
