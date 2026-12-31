import { StyleSheet } from 'react-native'
import { feedback, radii, spacing } from '../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../theme/themed-styles'

export const mobileDiffReviewControlStylesSheet = themedStyleSheet((colors) => ({
  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    gap: spacing.sm,
    backgroundColor: colors.bgBase,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  // Sized like SheetPrimaryButton so the bar matches every other bottom action.
  navButton: {
    width: 48,
    height: 48,
    borderRadius: radii.control,
    backgroundColor: colors.bgRaised,
    alignItems: 'center',
    justifyContent: 'center'
  },
  footerPrimary: {
    flex: 1
  },
  buttonPressed: {
    opacity: feedback.pressedOpacity
  },
  rangeField: {
    minHeight: 96,
    paddingVertical: spacing.md,
    alignItems: 'flex-start'
  },
  drawerButtonRow: {
    marginTop: spacing.md
  }
}))
