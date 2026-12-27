import { StyleSheet, Text } from 'react-native'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

/** Under the Running sheet's Failed workers: the desktop dock's Clear failed. */
export function MobileNativeChatClearFailedButton({
  pending,
  error,
  onPress
}: {
  pending: boolean
  /** Why the last Clear failed, until the next one. */
  error: string | null
  onPress: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return (
    <>
      <MobilePendingButton
        label={t('chat.liveRail.clearFailed', 'Clear failed')}
        style={styles.button}
        labelStyle={styles.label}
        spinnerColor={colors.textPrimary}
        pending={pending}
        onPress={onPress}
      />
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </>
  )
}

// The sheet's Stop all card, in the primary text color: Clear stops nothing.
const stylesSheet = themedStyleSheet((colors) => ({
  button: {
    marginTop: spacing.md,
    minHeight: 50,
    borderRadius: radii.surface,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.sheetGroup,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  label: { color: colors.textPrimary, fontSize: 17, fontWeight: '600' },
  error: {
    color: colors.statusRed,
    fontSize: 13,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm
  }
}))
