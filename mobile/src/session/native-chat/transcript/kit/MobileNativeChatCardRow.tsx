// One of several things to tick on a card: its name, and a few quiet words after it.
import { Children, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Check, ChevronRight } from 'lucide-react-native'
import { feedback, pressedStyle, radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { chatRowType } from '../messages/mobile-native-chat-message-styles'
import { CHAT_CARD_INSET, chatCardLabelType } from './mobile-native-chat-card-layout'
import { WORD_GAP } from './MobileNativeChatNotificationRow'

export type MobileNativeChatCardRowProps = {
  /** A logo or a face. */
  icon?: ReactNode
  title: string
  detail?: string | null
  onPress?: () => void
  /** One of several to tick, and whether it is; else the row goes somewhere. */
  checked?: boolean
  /** A short button's words at the end, in place of the chevron ("Copy"). */
  action?: string
  disabled?: boolean
  /** The detail is read in full, however long; else it stops at two lines. */
  wraps?: boolean
  fontScale: number
}

export function MobileNativeChatCardRow({
  icon,
  title,
  detail,
  onPress,
  checked,
  action,
  disabled = false,
  wraps = false,
  fontScale
}: MobileNativeChatCardRowProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const ticks = checked !== undefined
  return (
    <Pressable
      accessibilityRole={ticks ? 'checkbox' : onPress ? 'button' : undefined}
      accessibilityLabel={[title, detail, action].filter(Boolean).join(', ')}
      accessibilityState={{ disabled, ...(ticks ? { checked } : {}) }}
      // The page reads only the aria form.
      aria-checked={ticks ? checked : undefined}
      disabled={disabled || !onPress}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        disabled && styles.disabled,
        pressed && onPress && pressedStyle
      ]}
    >
      {icon}
      <Text numberOfLines={wraps ? undefined : 2} style={[styles.words, chatRowType(fontScale)]}>
        <Text style={[styles.title, chatCardLabelType(fontScale)]}>{title}</Text>
        {detail ? `${WORD_GAP}${detail}` : null}
      </Text>
      {ticks ? (
        <View style={[styles.box, checked && styles.boxOn]}>
          {checked ? <Check size={13} color={colors.composerSurface} strokeWidth={3} /> : null}
        </View>
      ) : action ? (
        <Text style={[styles.action, chatRowType(fontScale)]}>{action}</Text>
      ) : onPress ? (
        <ChevronRight size={16} strokeWidth={2} color={colors.textMuted} />
      ) : null}
    </Pressable>
  )
}

/** Rows of a card, parted by hairlines. */
export function MobileNativeChatCardRows({ children }: { children: ReactNode }): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.rows}>
      {Children.map(Children.toArray(children), (row, index) => (
        <View>
          {index > 0 ? <View style={styles.rule} /> : null}
          {row}
        </View>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // The rows' own height already parts them from what is above and under them.
  rows: { marginTop: spacing.xs, marginBottom: -spacing.sm, paddingHorizontal: CHAT_CARD_INSET },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: colors.composerBorder },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 46 },
  disabled: { opacity: feedback.disabledOpacity },
  words: { flex: 1, minWidth: 0, color: colors.textMuted, paddingVertical: spacing.sm },
  title: { color: colors.textPrimary },
  action: { color: colors.textPrimary, fontWeight: '500' },
  box: {
    width: 22,
    height: 22,
    borderRadius: radii.pill,
    borderWidth: 1.5,
    borderColor: colors.choiceBorder,
    alignItems: 'center',
    justifyContent: 'center'
  },
  boxOn: { borderColor: colors.textPrimary, backgroundColor: colors.textPrimary }
}))
