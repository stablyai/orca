import { LIST_ROW_PADDING } from '../../components/list/ListRow'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const mobileBotItemPageStylesSheet = themedStyleSheet((colors) => ({
  page: { flex: 1, backgroundColor: colors.sheetSurface },
  hidden: { display: 'none' },
  askDock: { flexShrink: 1, minHeight: 0, maxHeight: '60%' },
  askSlot: { flexShrink: 1, minHeight: 0, marginHorizontal: -spacing.sm },
  scroll: { flex: 1 },
  content: { gap: spacing.sm, paddingBottom: spacing.lg },
  head: { paddingHorizontal: LIST_ROW_PADDING, paddingTop: spacing.lg, gap: spacing.xs },
  titleOnly: { paddingBottom: spacing.sm },
  title: { ...type.detailTitle, color: colors.textPrimary },
  note: {
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: spacing.md,
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup
  },
  noteText: { ...type.footnote, color: colors.textMuted },
  noteBody: { color: colors.textPrimary },
  value: { flexDirection: 'row', alignItems: 'center', gap: spacing.xsm, maxWidth: 180 },
  valueText: { ...type.rowValue, color: colors.textSecondary, flexShrink: 1 },
  doneMeans: { gap: 2 },
  doneMeansLabel: { ...type.footnote, color: colors.textMuted },
  doneMeansText: { ...type.body, color: colors.textPrimary }
}))
