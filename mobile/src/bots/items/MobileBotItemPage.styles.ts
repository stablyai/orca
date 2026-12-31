import { LIST_ROW_PADDING } from '../../components/list/ListRow'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const mobileBotItemPageStyles = themedStyleSheet((colors) => ({
  page: { flex: 1, backgroundColor: colors.sheetSurface },
  // As chat caps its card: the activity stays in view and a tall card scrolls inside.
  askDock: { flexShrink: 1, minHeight: 0, maxHeight: '60%' },
  askDockTyping: { maxHeight: '100%' },
  // The card's own inset is the chat's screen edge; here the page already has one, so its edge meets the groups'.
  askSlot: { flexShrink: 1, minHeight: 0, marginHorizontal: -spacing.sm },
  scroll: { flex: 1 },
  content: { gap: spacing.sm, paddingBottom: spacing.lg },
  // Two edges: the groups' at the page inset, every text line at the rows' text. 16 below the header and,
  // with the content gap, 16 above the first group; a description brings its own bottom pad (or its Show
  // more row, whose height is that space).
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
