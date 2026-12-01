import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native'
import { RotateCcw } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { feedback, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { CodexResetCreditSummary } from '../accounts/usage/codex-reset-credit'
import { ListRow } from '../components/list/ListGroup'

export function ResetCreditAction({
  summary,
  subtitleFallback,
  useA11yLabel,
  busyA11yLabel,
  hintFallback,
  scopeLabel,
  actionLabel,
  busy,
  disabled,
  onPress
}: {
  subtitleFallback: string
  useA11yLabel: string
  busyA11yLabel: string
  hintFallback: string
  summary: CodexResetCreditSummary
  scopeLabel?: string | null
  actionLabel?: string
  busy: boolean
  disabled: boolean
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <ListRow
      title={summary.availabilityLabel}
      subtitle={[summary.expiryLabel, scopeLabel].filter(Boolean).join(' · ') || subtitleFallback}
      accessory={
        <Pressable
          style={({ pressed }) => [
            styles.button,
            disabled && styles.buttonDisabled,
            pressed && !disabled && styles.buttonPressed
          ]}
          onPress={onPress}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={
            busy ? busyA11yLabel : actionLabel ? summary.availabilityLabel : useA11yLabel
          }
          accessibilityHint={
            scopeLabel
              ? t(
                  'components.codexResetCreditAction.scopedHint',
                  'Uses one earned reset for {{scopeLabel}}',
                  { scopeLabel }
                )
              : hintFallback
          }
          accessibilityState={{ busy, disabled }}
          hitSlop={8}
        >
          {busy ? (
            <ActivityIndicator size="small" color={colors.textPrimary} />
          ) : (
            <RotateCcw size={14} color={colors.textPrimary} />
          )}
          <Text style={styles.buttonText}>
            {busy
              ? t('components.codexResetCreditAction.resetting', 'Resetting…')
              : (actionLabel ?? t('components.codexResetCreditAction.useReset', 'Use reset'))}
          </Text>
        </Pressable>
      }
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  button: {
    minHeight: 44,
    width: 104,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    borderRadius: radii.control,
    backgroundColor: colors.bgRaised
  },
  buttonPressed: {
    opacity: feedback.pressedOpacity
  },
  buttonDisabled: {
    opacity: feedback.disabledOpacity
  },
  buttonText: {
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.textPrimary
  }
}))
