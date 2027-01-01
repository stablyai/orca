import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { Check } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { LIST_ROW_PADDING } from '../../components/list/ListRow'
import { pressedStyle, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** A computer's Orca update as its Feed row shows it. */
export type HomeComputerUpdate = {
  value: string
  color: string
  /** Waits for a tap, drawn as a button; otherwise words that open the sheet. */
  offered: boolean
  running: boolean
  done: boolean
  /** Restarting, so being out of reach is expected. */
  away: boolean
  onPress: () => void
}

export function HomeComputerUpdateButton(props: { computer: string; update: HomeComputerUpdate }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const { update } = props
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('home.computers.updateLabel', '{{state}}, Orca on {{computer}}', {
        state: update.value,
        computer: props.computer
      })}
      hitSlop={{ top: 8, bottom: 8, left: 8 }}
      onPress={update.onPress}
      style={({ pressed }) => [styles.touch, pressed && pressedStyle]}
    >
      <View style={[styles.content, update.offered && styles.button]}>
        {update.running ? <ActivityIndicator size="small" color={colors.textSecondary} /> : null}
        {update.done ? <Check size={15} color={colors.textSecondary} strokeWidth={2.2} /> : null}
        <Text
          style={[styles.text, update.offered ? styles.buttonText : { color: update.color }]}
          numberOfLines={1}
        >
          {update.value}
        </Text>
      </View>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  touch: { minHeight: 44, justifyContent: 'center', paddingRight: LIST_ROW_PADDING },
  content: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  button: {
    minHeight: 32,
    paddingHorizontal: spacing.md,
    borderRadius: radii.control,
    backgroundColor: colors.translucentFill
  },
  text: { ...type.rowSubtitle, fontVariant: ['tabular-nums'] },
  buttonText: { ...type.buttonCompact, color: colors.textPrimary }
}))
