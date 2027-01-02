import { Pressable, Text, View } from 'react-native'
import { Check } from 'lucide-react-native'
import { MobileNativeChatOptionThumbnail } from '../session-options/MobileNativeChatOptionThumbnail'
import { radii, spacing, type, pressedStyle } from '../../../../theme/mobile-theme'
import { LIST_ROW_PADDING } from '../../../../components/list/ListGroup'
import {
  mobileNativeChatAskStylesSheet,
  PROMPT_CARD_MARK_SLOT,
  PROMPT_CARD_TEXT_INSET
} from './MobileNativeChatAsk.styles'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { nativeChatQuestionOptionLabel } from '#shared/native-chat/input/questions/native-chat-question-option-label'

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
        aria-checked={selected}
        style={({ pressed }) => [
          card.row,
          description ? card.rowTwoLine : null,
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
          <View style={styles.titleLine}>
            <Text style={[card.rowTitle, styles.title]}>{shown.shown}</Text>
            {recommended || shown.recommended ? (
              <Text style={styles.badge}>{t('chat.ask.recommended', 'Recommended')}</Text>
            ) : null}
          </View>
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
  titleLine: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.xsm,
    rowGap: spacing.xxs
  },
  title: { flexShrink: 1, minWidth: 0 },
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
