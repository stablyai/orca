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
import { feedback, radii, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useKeyboardPersistingTaps } from '../../../../platform/keyboard/keyboard-persisting-taps'
import {
  PromptSuggestionSwipeOverflow,
  promptSuggestionSwipeStyle
} from './PromptSuggestionSwipeOverflow'
import { hitTarget } from '../../../../ui/theme/tokens'

const EXPANDED_SUGGESTION_MAX_LINES = 3
const HINT_ICON_SIZE = 14
const HINT_WIDTH = HINT_ICON_SIZE + 2 * spacing.xs
// Centres the glyph on the first line’s hint slot.
const GLYPH_TOP = MESSAGE_PADDING_VERTICAL + (COMPOSER_LINE_HEIGHT - HINT_ICON_SIZE) / 2
const GLYPH_RIGHT = MESSAGE_PADDING_HORIZONTAL + spacing.xs

// Matches `composerInputStyles.messageText` padding and line height so accepting causes no jump.
export function MobileNativeChatPromptSuggestionGhost({
  suggestion,
  collapsed,
  showsSpaceHint,
  textStyle,
  hintStyle,
  onAccept,
  onMeasureHeight
}: {
  suggestion: string
  collapsed: boolean
  showsSpaceHint: boolean
  textStyle: AnimatedStyle<ViewStyle>
  hintStyle: AnimatedStyle<ViewStyle>
  onAccept: () => void
  onMeasureHeight?: (height: number) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const keepsField = useKeyboardPersistingTaps('always')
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
          <Animated.View pointerEvents="none" style={[styles.row, textStyle]}>
            <View aria-hidden style={styles.textWrap}>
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
          {showsSpaceHint ? (
            <View
              aria-hidden
              pointerEvents="none"
              style={styles.spaceHint}
              testID="native-chat-prompt-suggestion-space-hint"
            >
              <Text numberOfLines={1} style={styles.spaceHintText}>
                {t('chat.composer.spaceToAcceptSuggestion', 'Space to accept')}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
      {/* Outside the clipped overlay so the whole box takes taps over the field; RNW ignores hitSlop. */}
      <View ref={keepsField} style={[styles.accept, promptSuggestionSwipeStyle]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.composer.acceptPromptSuggestion', 'Accept suggestion')}
          onPress={onAccept}
          style={({ pressed }) => [styles.acceptButton, pressed && styles.acceptPressed]}
          testID="native-chat-prompt-suggestion-accept"
        >
          <Animated.View style={textStyle}>
            <Animated.View style={hintStyle}>
              <ChevronsRight size={HINT_ICON_SIZE} color={colors.textMuted} strokeWidth={2} />
            </Animated.View>
          </Animated.View>
        </Pressable>
        <PromptSuggestionSwipeOverflow />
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
  spaceHint: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    marginLeft: MESSAGE_PADDING_HORIZONTAL,
    marginTop: spacing.xxs,
    marginBottom: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
    borderRadius: radii.pill,
    backgroundColor: colors.composerControl
  },
  spaceHintText: {
    ...type.meta,
    color: colors.textMuted
  },
  // A 44 pt reach around the glyph, cut at the field's top and right edges so it never covers
  // the context line's Compact above or the send slot beside the field.
  accept: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: GLYPH_RIGHT + (HINT_ICON_SIZE + hitTarget) / 2,
    height: GLYPH_TOP + (HINT_ICON_SIZE + hitTarget) / 2
  },
  // Clips the glyph's swipe drift at the field's edge, as the overlay does for the text.
  acceptButton: {
    flex: 1,
    alignItems: 'flex-end',
    paddingTop: GLYPH_TOP,
    paddingRight: GLYPH_RIGHT,
    overflow: 'hidden'
  },
  acceptPressed: {
    opacity: feedback.pressedOpacity
  }
}))
