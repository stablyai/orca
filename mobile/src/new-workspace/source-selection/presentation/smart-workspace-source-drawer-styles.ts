import { StyleSheet } from 'react-native'
import { radii, spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../theme/themed-styles'
import { LIST_LEADING_INSET, LIST_ROW_PADDING } from '../../../components/list/ListGroup'

export const smartWorkspaceSourceDrawerStylesSheet = themedStyleSheet((colors) => ({
  root: {
    flex: 1,
    minHeight: 0
  },
  header: {
    marginTop: -spacing.xs,
    marginBottom: spacing.xs,
    flexShrink: 0
  },
  results: {
    flex: 1,
    minHeight: 0
  },
  list: {
    flex: 1,
    marginBottom: spacing.sm,
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.group,
    overflow: 'hidden'
  },
  // With no rows the footer's message stands alone on the sheet, not in an empty group.
  listEmpty: {
    backgroundColor: 'transparent'
  },
  listContent: {
    flexGrow: 1
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator,
    marginLeft: LIST_LEADING_INSET,
    marginRight: spacing.lg
  },
  // Pin dock to fill sheet bottom so flex-greedy FlatList cannot push TextInput below frame/keyboard.
  dock: {
    flexShrink: 0,
    backgroundColor: colors.sheetSurface,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
    zIndex: 2
  },
  tabRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs
  },
  tab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 36,
    paddingHorizontal: spacing.md,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: 'transparent',
    backgroundColor: colors.sheetGroup
  },
  tabSelected: { borderColor: colors.textPrimary },
  tabText: { ...type.rowSubtitle, color: colors.textPrimary },
  tabTextSelected: { fontWeight: '600' },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 36,
    paddingHorizontal: spacing.md,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: 'transparent',
    backgroundColor: colors.sheetGroup
  },
  chipSelected: { borderColor: colors.textPrimary },
  chipText: { ...type.rowSubtitle, color: colors.textPrimary },
  chipTextSelected: { fontWeight: '600' },
  crossRepo: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.group,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: spacing.md,
    marginBottom: spacing.sm,
    gap: spacing.sm
  },
  crossRepoText: { ...type.rowSubtitle, color: colors.textSecondary },
  crossRepoActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm
  },
  crossRepoDismiss: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: radii.button,
    backgroundColor: colors.translucentFill
  },
  crossRepoDismissText: { ...type.button, color: colors.textPrimary },
  crossRepoSwitch: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: radii.button,
    backgroundColor: colors.accentBlue
  },
  crossRepoSwitchText: { ...type.button, color: colors.onAccent },
  notice: {
    fontSize: 13,
    color: colors.textSecondary,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingBottom: spacing.sm
  },
  errorNotice: {
    fontSize: 13,
    color: colors.statusRed,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingBottom: spacing.sm
  },
  loading: {
    paddingVertical: spacing.lg,
    alignItems: 'center'
  },
  empty: {
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.xl,
    textAlign: 'center',
    color: colors.textSecondary,
    fontSize: 13
  }
}))
