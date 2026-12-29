import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { LIST_ROW_PADDING } from '../components/list/ListGroup'

export const stylesSheet = themedStyleSheet((colors) => ({
  // A grouped page, as Settings and Edit computer are: sheetGroup groups on the grey page.
  container: {
    flex: 1,
    backgroundColor: colors.groupedPage
  },
  bar: { backgroundColor: colors.groupedPage },
  scroll: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm
  },
  // Settings' note under a group: 13/18 secondary at the rows' text edge.
  groupNote: {
    ...type.footnote,
    color: colors.textSecondary,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingTop: spacing.sm
  },
  fetchingDetail: {
    alignItems: 'flex-start',
    marginTop: spacing.xs
  }
}))
