import { Pressable, Text, View } from 'react-native'
import { Check } from 'lucide-react-native'
import { MobileNativeChatOptionThumbnail } from '../session-options/MobileNativeChatOptionThumbnail'
import { radii, spacing, type, pressedStyle } from '../../../../theme/mobile-theme'
import { mobileNativeChatAskStylesSheet, PROMPT_CARD_MARK_SLOT } from './MobileNativeChatAsk.styles'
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
  onPress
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
}): React.JSX.Element {
  const colors = useMobileColors()
  const card = useThemedStyles(mobileNativeChatAskStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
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
          styles.option,
          selected && styles.picked,
          pressed && pressedStyle
        ]}
        disabled={disabled}
        onPress={onPress}
      >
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
        <View style={card.rowBody}>
          <Text style={card.rowTitle}>
            {shown.shown}
            {recommended || shown.recommended ? (
              <>
                {/* An en space: 8 pt at this size. */}
                {'\u2002'}
                <Text style={styles.recommended}>{t('chat.ask.recommended', 'Recommended')}</Text>
              </>
            ) : null}
          </Text>
          {/* A tap only picks (Send answers), so the picked row shows its whole hint. */}
          {description ? (
            <Text style={card.rowSubtitle} numberOfLines={selected ? undefined : 3}>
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
  option: { minHeight: 44, paddingHorizontal: spacing.sm, borderRadius: radii.control },
  picked: { backgroundColor: colors.answerCardRow },
  recommended: { fontSize: type.meta.fontSize, color: colors.statusGreen },
  previewInset: {
    marginLeft: spacing.sm + PROMPT_CARD_MARK_SLOT + spacing.md,
    marginRight: spacing.sm,
    marginBottom: spacing.md
  }
}))
