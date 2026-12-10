import { Pressable, Text, View } from 'react-native'
import { Check } from 'lucide-react-native'
import { MobileNativeChatOptionThumbnail } from '../session-options/MobileNativeChatOptionThumbnail'
import { radii, spacing, type, pressedStyle } from '../../../../theme/mobile-theme'
import { LIST_ROW_PADDING } from '../../../../components/list/ListGroup'
import {
  ASK_ROW_HEIGHT,
  mobileNativeChatAskStylesSheet,
  PROMPT_CARD_MARK_SLOT,
  PROMPT_CARD_TEXT_INSET
} from './MobileNativeChatAsk.styles'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { nativeChatQuestionOptionLabel } from '../../../../../../src/shared/native-chat/input/questions/native-chat-question-option-label'

/** One choice in the card's group: a radio (or a check for pick-several), its title and hint. */
export function MobileNativeChatAskOptionRow({
  label,
  description,
  recommended,
  preview,
  onPreview,
  selected,
  multi,
  disabled,
  onPress,
  textScale = 1,
  fullDescription = false
}: {
  label: string
  description?: string
  recommended?: boolean
  /** Read-only inspection is separate from choosing the option. */
  preview?: string
  onPreview?: () => void
  selected: boolean
  multi?: boolean
  disabled: boolean
  onPress: () => void
  /** The reader's chat text size as a factor on the title and hint; rows grow with it, never under 44. */
  textScale?: number
  /** Every hint whole, not three lines until picked. */
  fullDescription?: boolean
}): React.JSX.Element {
  const card = useThemedStyles(mobileNativeChatAskStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const hasPreview = Boolean(preview && onPreview)
  // Agents mark their pick inline ("Tabs (Recommended)"); the answer keeps the full label.
  const shown = nativeChatQuestionOptionLabel(label)
  return (
    <View>
      <Pressable
        accessibilityRole={multi ? 'checkbox' : 'radio'}
        accessibilityState={{ checked: selected, disabled }}
        style={({ pressed }) => [
          card.row,
          description ? card.rowTwoLine : null,
          textScale !== 1 &&
            askScaledRowHeight(
              description ? ASK_ROW_HEIGHT.twoLine : ASK_ROW_HEIGHT.oneLine,
              textScale
            ),
          pressed && pressedStyle
        ]}
        disabled={disabled}
        onPress={onPress}
      >
        <MobileNativeChatAskMark selected={selected} multi={multi} />
        <View style={card.rowBody}>
          <View style={styles.titleLine}>
            <Text
              style={[card.rowTitle, styles.title, askScaledText(type.rowTitle, textScale)]}
              lineBreakStrategyIOS="hangul-word"
            >
              {shown.shown}
            </Text>
            {recommended || shown.recommended ? <MobileNativeChatAskRecommended /> : null}
          </View>
          {/* A tap only picks (Send answers), so the picked row shows its whole hint. */}
          {description ? (
            <Text
              style={[card.rowSubtitle, askScaledText(type.rowSubtitle, textScale)]}
              numberOfLines={selected || fullDescription ? undefined : 3}
              lineBreakStrategyIOS="hangul-word"
            >
              {description}
            </Text>
          ) : null}
        </View>
      </Pressable>
      {hasPreview ? (
        <View style={styles.previewInset}>
          <MobileNativeChatOptionThumbnail label={label} preview={preview!} onPress={onPreview!} />
        </View>
      ) : null}
    </View>
  )
}

/** The option's radio, or a check box where several may be picked. */
export function MobileNativeChatAskMark({
  selected,
  multi
}: {
  selected: boolean
  multi?: boolean
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View
      style={[
        styles.mark,
        multi ? styles.markSquare : styles.markRound,
        selected && styles.markOn,
        selected && multi && styles.markSquareOn
      ]}
    >
      {selected ? (
        multi ? (
          <Check size={14} color={colors.bgBase} strokeWidth={3} />
        ) : (
          <View style={styles.dot} />
        )
      ) : null}
    </View>
  )
}

/** The agent's pick, beside the option's title. */
export function MobileNativeChatAskRecommended(): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return <Text style={styles.badge}>{t('chat.ask.recommended', 'Recommended')}</Text>
}

/** A type role at the reader's chat text size; nothing at the default. */
export function askScaledText(
  role: { fontSize: number; lineHeight: number },
  scale: number
): { fontSize: number; lineHeight: number } | null {
  return scale === 1
    ? null
    : { fontSize: role.fontSize * scale, lineHeight: role.lineHeight * scale }
}

const MIN_TOUCH_TARGET = 44

function askScaledRowHeight(base: number, scale: number): { minHeight: number } {
  return { minHeight: Math.max(MIN_TOUCH_TARGET, base * scale) }
}

const DOT_SIZE = 10
const RING_WIDTH = 1.5

const stylesSheet = themedStyleSheet((colors) => ({
  mark: {
    width: PROMPT_CARD_MARK_SLOT,
    height: PROMPT_CARD_MARK_SLOT,
    borderWidth: RING_WIDTH,
    borderColor: colors.textMuted,
    alignItems: 'center',
    justifyContent: 'center'
  },
  markRound: { borderRadius: radii.pill },
  markSquare: { borderRadius: radii.mark },
  markOn: { borderColor: colors.textPrimary },
  markSquareOn: { backgroundColor: colors.textPrimary },
  dot: {
    width: DOT_SIZE,
    height: DOT_SIZE,
    borderRadius: radii.pill,
    backgroundColor: colors.textPrimary
  },
  titleLine: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.xsm,
    rowGap: spacing.xxs
  },
  title: { flexShrink: 1 },
  badge: {
    ...type.badge,
    overflow: 'hidden',
    color: colors.statusGreen,
    backgroundColor: colors.choiceSelectedFill,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.xsm,
    paddingVertical: spacing.xxs
  },
  previewInset: {
    marginLeft: PROMPT_CARD_TEXT_INSET,
    marginRight: LIST_ROW_PADDING,
    marginBottom: spacing.md
  }
}))
