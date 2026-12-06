import { feedback, layout, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const fileExplorerStylesSheet = themedStyleSheet((colors) => ({
  container: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  // Inside a sheet's tab, the tree sits on the sheet.
  onSheet: { backgroundColor: 'transparent' },
  header: {
    backgroundColor: colors.bgBase
  },
  list: { flex: 1 },
  listContent: {
    paddingVertical: spacing.sm
  },
  // ListRow's measures: 48 pt, 15 pt names, a 24 pt icon slot, 12 pt before the text.
  row: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingRight: layout.screenInset
  },
  resultRow: {
    minHeight: 60,
    paddingLeft: layout.screenInset
  },
  // A translucent wash: bgRaised is the page's own colour in light mode and on sheets.
  rowPressed: {
    backgroundColor: colors.translucentFill
  },
  rowDisabled: {
    opacity: feedback.disabledOpacity
  },
  // The folder's disclosure, trailing; files keep it empty so the git letters line up.
  disclosureSlot: {
    width: 16,
    alignItems: 'center'
  },
  iconSlot: {
    width: 24,
    marginRight: spacing.xs,
    alignItems: 'center'
  },
  rowTextBlock: {
    flex: 1,
    minWidth: 0
  },
  rowTitle: {
    ...type.rowTitle,
    color: colors.textPrimary
  },
  rowFolder: {
    ...type.rowSubtitle,
    color: colors.textSecondary
  },
  // Desktop sets ignored names in italics as well as dimming them.
  rowTitleIgnored: {
    fontStyle: 'italic'
  },
  // Same letter badge as the Source Control rows.
  statusLetter: {
    fontFamily: type.codeDense.fontFamily,
    fontSize: type.codeDense.fontSize,
    fontWeight: '700'
  },
  inlineStatusRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingRight: layout.screenInset
  },
  inlineStatusText: {
    color: colors.textSecondary,
    fontSize: typography.metaSize
  },
  inlineStatusFill: {
    flex: 1,
    minWidth: 0,
    color: colors.textSecondary,
    fontSize: typography.metaSize
  },
  showMoreText: {
    color: colors.accentBlue,
    fontSize: 15,
    fontWeight: '500'
  },
  entryCount: {
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  inlineErrorText: {
    flex: 1,
    minWidth: 0,
    color: colors.statusRed,
    fontSize: typography.metaSize
  },
  // A text action on the error's line, 44 pt tall.
  inlineRetryButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm
  },
  inlineRetryText: {
    color: colors.accentBlue,
    fontSize: 15,
    fontWeight: '500'
  }
}))
