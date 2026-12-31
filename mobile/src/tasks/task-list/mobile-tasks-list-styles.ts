import { themedStyleSheet } from '../../theme/themed-styles'
import { radii, spacing } from '../../theme/mobile-theme'

export const mobileTasksListStylesSheet = themedStyleSheet((colors) => ({
  // A translucent wash reads on the grouped page's grey and on white.
  taskRowPressed: {
    backgroundColor: colors.translucentFill
  },
  taskTitle: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
    color: colors.textPrimary,
    lineHeight: 18
  },
  repoDot: {
    width: 7,
    height: 7,
    borderRadius: radii.pill
  },
  pickerRepoDot: {
    width: 9,
    height: 9,
    borderRadius: radii.pill
  },
  subtitle: {
    flex: 1,
    fontSize: 11,
    color: colors.textSecondary
  },
  statusPillSelf: {
    alignSelf: 'flex-start',
    backgroundColor: colors.bgRaised,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    marginTop: spacing.sm
  },
  linearStatePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  linearStateDot: {
    width: 7,
    height: 7,
    borderRadius: radii.pill
  },
  statusText: {
    fontSize: 11,
    color: colors.textSecondary
  },
  statusTextFlex: {
    flex: 1,
    minWidth: 0
  }
}))
