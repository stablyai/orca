import { radii, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const localFolderSheetStyles = themedStyleSheet((colors) => ({
  fill: { flex: 1, minHeight: 0 },
  content: {
    gap: spacing.md,
    paddingBottom: spacing.xl
  },
  emptyCard: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
    gap: spacing.xs
  },
  emptyTitle: {
    ...type.rowTitle,
    color: colors.textPrimary,
    fontWeight: '600'
  },
  emptyBody: {
    ...type.rowSubtitle,
    color: colors.textSecondary,
    lineHeight: 19
  },
  iconChip: {
    width: 28,
    height: 28,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center'
  },
  rowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4
  },
  iconActionBtn: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control
  },
  disabledBtn: {
    opacity: 0.3
  },
  card: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    padding: spacing.md
  },
  iconGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm
  },
  iconOption: {
    width: 40,
    height: 40,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    alignItems: 'center',
    justifyContent: 'center'
  },
  colorRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm
  },
  colorSwatch: {
    width: 32,
    height: 32,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  colorSwatchActive: {
    borderWidth: 2,
    borderColor: colors.textPrimary
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: radii.control,
    borderWidth: 1.5,
    borderColor: colors.borderSubtle,
    alignItems: 'center',
    justifyContent: 'center'
  },
  helperText: {
    ...type.rowSubtitle,
    color: colors.textSecondary,
    lineHeight: 19,
    paddingHorizontal: spacing.xs
  },
  jsonInput: {
    minHeight: 150,
    maxHeight: 280,
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    padding: spacing.md,
    color: colors.textPrimary,
    fontFamily: typography.monoFamily,
    fontSize: 12,
    lineHeight: 18
  },
  previewCard: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    padding: spacing.md,
    gap: 4
  },
  previewErrorCard: {
    borderColor: colors.statusRed
  },
  previewTitle: {
    ...type.rowSubtitle,
    color: colors.textPrimary,
    fontWeight: '600',
    marginBottom: 2
  },
  previewRow: {
    ...type.rowSubtitle,
    color: colors.textSecondary
  },
  previewErrorText: {
    ...type.rowSubtitle,
    color: colors.statusRed
  }
}))
