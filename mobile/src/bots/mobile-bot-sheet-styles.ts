import { themedStyleSheet } from '../theme/themed-styles'
import { feedback, spacing } from '../theme/mobile-theme'

/** A row's quiet text button's height, before its hit slop. */
export const TEXT_BUTTON_HEIGHT = 32

// Only what the option rows lack; rows, groups and labels are in mobile-bot-option-styles.
export const sheetStylesSheet = themedStyleSheet((colors) => ({
  textButton: {
    minHeight: TEXT_BUTTON_HEIGHT,
    justifyContent: 'center',
    paddingHorizontal: spacing.xs
  },
  textButtonDisabled: { opacity: feedback.disabledOpacity },
  textButtonLabel: {
    fontSize: 13,
    color: colors.textSecondary
  },
  textButtonAccent: { fontWeight: '500', color: colors.accentBlue }
}))
