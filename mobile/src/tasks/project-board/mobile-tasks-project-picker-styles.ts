import { themedStyleSheet } from '../../theme/themed-styles'
import { radii, spacing, concentricRadius, type } from '../../theme/mobile-theme'

import { FIELD_ROW_HEIGHT } from '../../components/composer-input/composer-input-styles'

export const mobileTasksProjectPickerStylesSheet = themedStyleSheet((colors) => ({
  boardContainer: {
    gap: spacing.md,
    padding: spacing.md
  },
  boardColumn: {
    width: 300,
    maxHeight: '100%',
    borderRadius: radii.group,
    backgroundColor: colors.translucentFill,
    overflow: 'hidden'
  },
  boardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.xs
  },
  boardTitle: { ...type.sectionHeaderProminent, flex: 1, color: colors.textPrimary },
  boardCount: { ...type.footnote, color: colors.textMuted },
  boardCard: {
    margin: spacing.sm,
    marginBottom: 0,
    borderRadius: concentricRadius(radii.group, spacing.sm),
    backgroundColor: colors.sheetGroup,
    padding: spacing.md
  },
  repoPickerGroup: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.group,
    overflow: 'hidden'
  },
  pagePickerList: {
    maxHeight: 420,
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.group
  },
  projectPickerControls: {
    gap: spacing.sm,
    marginBottom: spacing.md
  },
  projectWarningBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    marginBottom: spacing.md,
    borderWidth: 1,
    borderColor: colors.statusAmber,
    borderRadius: radii.group,
    backgroundColor: colors.sheetGroup
  },
  projectWarningTextWrap: {
    flex: 1,
    minWidth: 0
  },
  projectWarningTitle: { ...type.rowSubtitle, fontWeight: '600', color: colors.textPrimary },
  projectWarningText: { ...type.footnote, color: colors.textSecondary, marginTop: 2 },
  projectDataNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginTop: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radii.group,
    backgroundColor: colors.sheetGroup
  },
  projectDataNoticeText: { ...type.rowSubtitle, flex: 1, color: colors.statusAmber },
  projectPasteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  projectPasteInput: {
    flex: 1
  },
  projectPasteButton: {
    minHeight: FIELD_ROW_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center'
  },
  pickerStack: {
    gap: spacing.md,
    marginBottom: spacing.md
  },
  iconActionButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))
