import { StyleSheet } from 'react-native'
import {
  LIST_LEADING_INSET,
  LIST_LEADING_SLOT,
  LIST_ROW_PADDING
} from '../components/list/ListGroup'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'

export const stylesSheet = themedStyleSheet((colors) => ({
  container: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  header: {
    backgroundColor: colors.bgBase
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: LIST_LEADING_INSET,
    marginRight: spacing.lg,
    backgroundColor: colors.separator
  },
  // ListRow's two-line anatomy: 60 pt, a 24 pt leading slot, 15 pt title, one 13 pt line.
  row: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: spacing.sm
  },
  // A translucent wash: bgRaised is the page's own colour in light mode.
  rowPressed: {
    backgroundColor: colors.translucentFill
  },
  leading: {
    width: LIST_LEADING_SLOT,
    alignItems: 'center',
    justifyContent: 'center'
  },
  main: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  // History has no unread state, so every title reads at the settings weight.
  title: {
    ...type.rowTitle,
    fontWeight: '400',
    flex: 1,
    minWidth: 0,
    color: colors.textPrimary
  },
  timeAgo: {
    ...type.rowSubtitle,
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  },
  source: {
    ...type.meta,
    maxWidth: '44%',
    color: colors.textMuted
  },
  detail: {
    ...type.rowSubtitle,
    flex: 1,
    minWidth: 0,
    color: colors.textSecondary
  }
}))
