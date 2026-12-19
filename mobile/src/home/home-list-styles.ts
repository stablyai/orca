import { StyleSheet } from 'react-native'
import {
  LIST_LEADING_INSET,
  LIST_LEADING_SLOT,
  LIST_ROW_PADDING
} from '../components/list/ListGroup'
import { radii, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'

/** Where a row's text starts, as in a ListRow with a leading slot: separators and nested rows line up with it. */
export const HOME_ROW_TEXT_INSET = LIST_LEADING_INSET
// Where a row's title starts, shared with the agent rows so every status sits on its title.
const ROW_TEXT_TOP = 9
// ListRow's height with a subtitle.
const TWO_LINE_ROW_HEIGHT = 60

/** Home's grouped lists, on ListRow's values: a status column, a title and a wrapping detail line. */
export const homeListStylesSheet = themedStyleSheet((colors) => ({
  // Settings' gap between groups, for a group that has no header.
  headinglessGroup: { marginTop: spacing.lg },
  group: { backgroundColor: colors.sheetGroup, borderRadius: radii.surface, overflow: 'hidden' },
  // Virtualized rows draw the rounded card themselves so long lists stay one FlatList.
  virtualGroupCell: {
    marginHorizontal: spacing.lg,
    backgroundColor: colors.sheetGroup,
    overflow: 'hidden'
  },
  virtualGroupFirst: { borderTopLeftRadius: radii.surface, borderTopRightRadius: radii.surface },
  virtualGroupLast: {
    borderBottomLeftRadius: radii.surface,
    borderBottomRightRadius: radii.surface
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingLeft: LIST_ROW_PADDING
  },
  search: { marginBottom: spacing.sm },
  // A translucent wash: bgRaised matches sheetGroup in dark, so it would not show.
  rowPressed: { backgroundColor: colors.translucentFill },
  rowDisabled: { opacity: 0.45 },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator,
    marginLeft: HOME_ROW_TEXT_INSET
  },
  fullSeparator: { marginLeft: LIST_ROW_PADDING },
  // Top-aligned with the title, so a wrapped detail never pulls the status off it.
  status: {
    width: LIST_LEADING_SLOT,
    height: type.rowTitle.lineHeight,
    marginTop: ROW_TEXT_TOP,
    alignItems: 'center',
    justifyContent: 'center'
  },
  // A computer's connection, centred in the status column like an agent's state.
  statusDot: { width: 8, height: 8, borderRadius: radii.pill },
  // Title and subtitle make ListRow's 60 pt: 9 + 20 + 2 + 18 + 11, the title on the agent rows' top edge.
  text: {
    flex: 1,
    minWidth: 0,
    paddingTop: ROW_TEXT_TOP,
    paddingBottom:
      TWO_LINE_ROW_HEIGHT -
      ROW_TEXT_TOP -
      type.rowTitle.lineHeight -
      spacing.xxs -
      type.rowSubtitle.lineHeight,
    gap: spacing.xxs
  },
  title: { ...type.rowTitle, fontWeight: '500', color: colors.textPrimary },
  subtitle: { ...type.rowSubtitle, color: colors.textSecondary },
  detail: { ...type.rowSubtitle, color: colors.textMuted },
  // Centred on the whole row; the row itself top-aligns so the status column tracks the title.
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    flexShrink: 0,
    gap: spacing.md,
    paddingRight: LIST_ROW_PADDING
  },
  meta: { ...type.meta, color: colors.textMuted },
  // A computer's needs-you count: the one badge every needs-you count wears.
  countBadge: {
    minWidth: 20,
    height: 20,
    paddingHorizontal: spacing.xsm,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.agentQuestion
  },
  countBadgeText: { ...type.badge, color: colors.onAgentQuestion, fontVariant: ['tabular-nums'] }
}))
