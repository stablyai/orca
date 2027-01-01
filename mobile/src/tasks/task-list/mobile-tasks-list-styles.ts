import { themedStyleSheet } from '../../theme/themed-styles'
import { radii, spacing, type } from '../../theme/mobile-theme'

export const mobileTasksListStylesSheet = themedStyleSheet((colors) => ({
  // A translucent wash reads on the grouped page's grey and on white.
  taskRowPressed: {
    backgroundColor: colors.translucentFill
  },
  taskTitle: {
    ...type.rowTitle,
    flex: 1,
    color: colors.textPrimary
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
    ...type.rowSubtitle,
    flex: 1,
    color: colors.textSecondary
  },
  statusPillSelf: {
    alignSelf: 'flex-start',
    backgroundColor: colors.translucentFill,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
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
  statusText: { ...type.meta, color: colors.textSecondary },
  statusTextFlex: {
    flex: 1,
    minWidth: 0
  }
}))
