import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ReadFirst } from '../../components/bottom-drawer/ReadFirst'
import { usePressOnce } from '../../components/bottom-drawer/second-tap-guard'
import { MobilePendingButton } from '../../components/controls/MobilePendingButton'
import { feedback, spacing, type } from '../../theme/mobile-theme'
import { sheetPrimaryButtonStylesSheet } from '../../components/sheets/SheetPrimaryButton'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

type MobileMarkdownNoteBarAction = {
  label: string
  onPress: () => void
  disabled?: boolean
  pending?: boolean
}

export type MobileMarkdownNoteBarProps = {
  /** One line about the note, e.g. a save error or "Changed on Studio". */
  reason?: { text: string; color?: string }
  /** The quiet way out at the leading edge, e.g. Discard. */
  quiet?: MobileMarkdownNoteBarAction
  /** The next step at the trailing edge, e.g. Save; secondary for a step that changes nothing. */
  primary?: MobileMarkdownNoteBarAction & {
    /** What it acts on too, where the next draft's bar looks the same. */
    id: string
    secondary?: boolean
  }
}

/** The note's next step at its foot, shown while the keyboard is down, on a sheet's primary button. */
export function MobileMarkdownNoteBar({ reason, quiet, primary }: MobileMarkdownNoteBarProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const primaryStyles = useThemedStyles(sheetPrimaryButtonStylesSheet)
  const insets = useSafeAreaInsets()
  const once = usePressOnce(primary?.id)
  const ink = primary?.secondary ? colors.textPrimary : colors.bgBase
  // With no quiet action, the reason takes the leading slot beside the button.
  const inlineReason = reason && !quiet && primary ? reason : null
  return (
    <View style={[styles.bar, { paddingBottom: spacing.md + insets.bottom }]}>
      {reason && !inlineReason ? (
        <Text
          style={[styles.reason, reason.color ? { color: reason.color } : null]}
          numberOfLines={3}
        >
          {reason.text}
        </Text>
      ) : null}
      {quiet || primary ? (
        <ReadFirst style={styles.row}>
          {inlineReason ? (
            <Text
              style={[
                styles.inlineReason,
                inlineReason.color ? { color: inlineReason.color } : null
              ]}
              numberOfLines={2}
            >
              {inlineReason.text}
            </Text>
          ) : null}
          {quiet ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: quiet.disabled === true }}
              disabled={quiet.disabled}
              onPress={once(quiet.onPress)}
              style={({ pressed }) => [
                styles.quiet,
                pressed && styles.pressed,
                quiet.disabled && styles.disabled
              ]}
            >
              <Text style={styles.quietLabel}>{quiet.label}</Text>
            </Pressable>
          ) : null}
          {inlineReason ? null : <View style={styles.spacer} />}
          {primary ? (
            <MobilePendingButton
              label={primary.label}
              pending={primary.pending}
              disabled={primary.disabled}
              onPress={once(primary.onPress)}
              style={[
                primaryStyles.button,
                styles.button,
                primary.secondary && styles.buttonSecondary
              ]}
              labelStyle={[primaryStyles.label, { color: ink }]}
              spinnerColor={ink}
            />
          ) : null}
        </ReadFirst>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  bar: {
    gap: spacing.sm,
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle,
    backgroundColor: colors.chatCanvas
  },
  reason: {
    ...type.meta,
    color: colors.textSecondary,
    textAlign: 'center'
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  inlineReason: { ...type.footnote, flex: 1, color: colors.textSecondary },
  spacer: { flex: 1 },
  // No inset of its own, so the label starts on the note's text edge.
  quiet: {
    flexShrink: 1,
    minHeight: 48,
    minWidth: 44,
    justifyContent: 'center'
  },
  quietLabel: { ...type.button, color: colors.textSecondary },
  // The sheet's primary button, kept wide enough that Save and Refresh read as the bar's one action.
  button: { minWidth: 120 },
  buttonSecondary: { backgroundColor: colors.bgRaised },
  pressed: { opacity: feedback.pressedOpacity },
  disabled: { opacity: feedback.disabledOpacity }
}))
