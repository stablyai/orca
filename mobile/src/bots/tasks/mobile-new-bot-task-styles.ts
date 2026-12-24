import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const mobileNewBotTaskStylesSheet = themedStyleSheet((colors) => ({
  page: { flex: 1 },
  scroll: { flex: 1 },
  formContent: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xl,
    gap: spacing.md
  },
  fieldBlock: { gap: spacing.xs },
  fieldLabel: { ...type.footnote, color: colors.textMuted, paddingHorizontal: 2 },
  titleInput: {
    ...type.body,
    color: colors.textPrimary,
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    minHeight: 44
  },
  multilineInput: {
    ...type.body,
    color: colors.textPrimary,
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    minHeight: 84,
    maxHeight: 160
  },
  doneMeansInput: {
    ...type.body,
    color: colors.textPrimary,
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    minHeight: 64,
    maxHeight: 120
  },
  collapseToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 2
  },
  collapseToggleText: { ...type.footnote, color: colors.textSecondary, fontWeight: '600' },
  botBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: 210
  },
  botName: { ...type.rowValue, color: colors.textPrimary, flexShrink: 1 },
  machinePill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radii.mark,
    backgroundColor: colors.bgRaised
  },
  machinePillText: { ...type.footnote, color: colors.textMuted, maxWidth: 96 },
  mutedText: { ...type.rowValue, color: colors.textMuted },
  helperText: { ...type.footnote, color: colors.textMuted, paddingHorizontal: 2 },
  noticeBox: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup
  },
  noticeText: { ...type.footnote, color: colors.textSecondary },
  errorBox: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup
  },
  errorText: { ...type.footnote, color: colors.statusRed }
}))
