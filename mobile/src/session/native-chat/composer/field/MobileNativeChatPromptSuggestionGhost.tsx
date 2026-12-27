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
import { useKeyboardPersistingTaps } from '../../../../platform/keyboard/keyboard-persisting-taps'
import {
  PromptSuggestionSwipeOverflow,
  promptSuggestionSwipeStyle
} from './PromptSuggestionSwipeOverflow'
import { hitTarget } from '../../../../ui/theme/tokens'

const EXPANDED_SUGGESTION_MAX_LINES = 3
const HINT_ICON_SIZE = 25
const HINT_ICON_STROKE = 1.6
// The room the text leaves for the glyph.
const HINT_WIDTH = 22
// Centres the glyph on the first line.
const GLYPH_TOP = MESSAGE_PADDING_VERTICAL + (COMPOSER_LINE_HEIGHT - HINT_ICON_SIZE) / 2
// The chevrons end at 18 of the icon's 24 units, plus half a stroke; that edge sits on the text inset.
const GLYPH_RIGHT =
  MESSAGE_PADDING_HORIZONTAL - (HINT_ICON_SIZE * (24 - 18 - HINT_ICON_STROKE / 2)) / 24
// How far the button reaches above the field: up to the context line's Compact, never over it.
const ACCEPT_RISE = spacing.sm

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
          <View pointerEvents="none" style={styles.row}>
            <View aria-hidden style={styles.textWrap}>
              <Animated.View style={textStyle}>
                <Text
                  numberOfLines={collapsed ? 1 : EXPANDED_SUGGESTION_MAX_LINES}
                  ellipsizeMode="tail"
                  style={styles.text}
                >
                  {suggestion}
                </Text>
              </Animated.View>
            </View>
            <View style={styles.hintSlot} />
          </View>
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
          <Animated.View style={hintStyle}>
            <ChevronsRight
              size={HINT_ICON_SIZE}
              color={colors.textSecondary}
              strokeWidth={HINT_ICON_STROKE}
            />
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
  // Clips the text's swipe drift before it reaches the glyph.
  textWrap: {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden'
  },
  text: {
    fontSize: COMPOSER_TEXT_SIZE,
    lineHeight: COMPOSER_LINE_HEIGHT,
    color: colors.textMuted
  },
  hintSlot: {
    width: HINT_WIDTH
  },
  // Ends at the field's right edge, clear of the send slot beside it.
  accept: {
    position: 'absolute',
    top: -ACCEPT_RISE,
    right: 0,
    width: hitTarget,
    height: hitTarget
  },
  // Keeps the glyph's empty margin from widening the iOS swipe scroller as it drifts.
  acceptButton: {
    flex: 1,
    alignItems: 'flex-end',
    paddingTop: GLYPH_TOP + ACCEPT_RISE,
    paddingRight: GLYPH_RIGHT,
    overflow: 'hidden'
  },
  acceptPressed: {
    opacity: feedback.pressedOpacity
  }
}))
