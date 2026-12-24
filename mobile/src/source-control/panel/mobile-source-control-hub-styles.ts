import { StyleSheet } from 'react-native'
import { layout, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const hubStylesSheet = themedStyleSheet((colors) => ({
  // On the page's edge, with the branch line and section headers under it.
  segments: {
    marginHorizontal: layout.screenInset,
    marginTop: spacing.sm,
    backgroundColor: colors.bgPanel
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle
  },
  chipPressed: {
    opacity: 0.7
  },
  chipIcon: {
    width: 18,
    alignItems: 'center'
  },
  chipNumber: {
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    fontWeight: '700'
  },
  statePill: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 1,
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth
  },
  statePillText: {
    fontSize: typography.metaSize,
    fontWeight: '700'
  },
  rollup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4
  },
  rollupText: {
    fontSize: typography.metaSize,
    fontWeight: '600'
  },
  comment: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4
  },
  commentText: {
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    fontWeight: '600'
  },
  chipSpacer: {
    flex: 1,
    minWidth: spacing.sm
  },
  chipCreateText: {
    color: colors.accentBlue,
    fontSize: typography.bodySize,
    fontWeight: '600'
  },
  chipMutedText: {
    flex: 1,
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  changesControls: {
    paddingHorizontal: layout.screenInset,
    marginTop: spacing.xs
  },
  tabBody: {
    flex: 1
  },
  tabBodyHidden: {
    display: 'none'
  },
  // A pushed screen (Checks, Comments) covers the hub until the shared pager owns the motion.
  screenLayer: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.bgBase
  },
  // The PR tab: a grouped page, grey under its white groups in light.
  pageGrouped: { backgroundColor: colors.groupedPage },
  segmentsOnGrey: { backgroundColor: colors.sheetGroup }
}))
