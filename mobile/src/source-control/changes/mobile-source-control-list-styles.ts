import { StyleSheet } from 'react-native'
import { feedback, layout, radii, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { COMPOSER_CONTROL_SIZE } from '../../components/composer-input/composer-input-styles'

const FILE_ROW_SLOT = 24
/** Where a file row's name starts inside the row: the slot, then 12 pt. */
export const FILE_ROW_TEXT_INSET = FILE_ROW_SLOT + spacing.md

export const listStylesSheet = themedStyleSheet((colors) => ({
  listContent: {
    paddingHorizontal: layout.screenInset
  },
  // SectionHeader brings its own row padding, so it reaches past the list's.
  sectionHeaderBleed: {
    marginHorizontal: -layout.screenInset
  },
  sectionAction: {
    ...type.buttonCompact,
    color: colors.textPrimary
  },
  // A real 44 pt target (pages ignore hitSlop) that overhangs the header's padding instead of growing it.
  sectionActionTarget: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    marginVertical: -(44 - type.buttonCompact.lineHeight) / 2
  },
  // The targets' own padding spaces them; the last one's text stays on the header's edge.
  sectionActions: {
    flexDirection: 'row',
    marginRight: -spacing.sm
  },
  sectionActionPressed: {
    opacity: feedback.pressedOpacity
  },
  sectionMeta: {
    color: colors.textSecondary,
    fontSize: 13
  },
  branchStateRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  branchStateText: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    lineHeight: 18
  },
  // ListRow's measures (48 pt, 60 with a folder line). Opaque so a left swipe uncovers Discard only as the row slides.
  // 2 pt either side of the 44 pt stage button keeps one-line rows at 48.
  fileRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: 2,
    backgroundColor: colors.bgBase
  },
  // On a grouped page (commit detail) the row takes the page's colour.
  fileRowOnPage: {
    backgroundColor: 'transparent'
  },
  // Under the text column, as ListRow draws it.
  fileRowSeparator: {
    position: 'absolute',
    left: FILE_ROW_TEXT_INSET,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator
  },
  fileRowTwoLine: {
    minHeight: 60
  },
  // A translucent wash over the opaque row: bgPanel is all but the page's own colour in light mode.
  fileRowPressed: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.translucentFill
  },
  fileRowUnavailable: {
    opacity: 0.72
  },
  // ListRow's 24 pt leading slot; with the row's gap the name starts 12 pt after it.
  statusBadge: {
    width: FILE_ROW_SLOT,
    marginRight: spacing.xs,
    alignItems: 'center'
  },
  statusBadgeText: {
    fontFamily: type.codeDense.fontFamily,
    fontSize: type.codeDense.fontSize,
    fontWeight: '700'
  },
  fileTextBlock: {
    flex: 1,
    minWidth: 0
  },
  fileName: {
    ...type.rowTitle,
    color: colors.textPrimary
  },
  fileNameGone: {
    color: colors.textSecondary,
    textDecorationLine: 'line-through'
  },
  fileMeta: {
    ...type.rowSubtitle,
    color: colors.textSecondary
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center'
  },
  conflictActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: spacing.xs
  },
  conflictActionButton: {
    minHeight: 30,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.control,
    backgroundColor: colors.bgRaised,
    alignItems: 'center',
    justifyContent: 'center'
  },
  conflictActionText: {
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '600'
  },
  iconButtonPressed: {
    backgroundColor: colors.translucentFill
  },
  iconButtonDisabled: {
    opacity: 0.45
  },
  commitBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
    backgroundColor: colors.bgPanel,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle
  },
  // A capsule beside the composer's round controls; the action's name matters more than an arrow.
  commitButton: {
    height: COMPOSER_CONTROL_SIZE,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceBright,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg
  },
  commitButtonSecondary: {
    backgroundColor: 'transparent',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  commitButtonDisabled: {
    backgroundColor: colors.composerControl
  },
  commitButtonText: {
    color: colors.bgBase,
    fontSize: typography.bodySize,
    fontWeight: '600'
  },
  commitButtonSecondaryText: {
    color: colors.textPrimary
  },
  commitButtonDisabledText: {
    color: colors.textMuted
  },
  commitFailure: {
    gap: spacing.xs
  },
  commitFailureLinks: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xl,
    minHeight: 28
  },
  commitFailureDetailsText: {
    color: colors.textSecondary,
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize,
    lineHeight: 17
  },
  commitFailureLaunchError: {
    color: colors.statusRed,
    fontSize: typography.metaSize,
    lineHeight: 16
  }
}))
