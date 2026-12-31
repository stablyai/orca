import { StyleSheet } from 'react-native'
import { radii, spacing } from '../theme/mobile-theme'
import { WORKTREE_ROW_LAYOUT } from '../worktree/row-presentation/worktree-list-row-layout'
import { themedStyleSheet } from '../theme/themed-styles'

export const hostScreenSecondaryStylesSheet = themedStyleSheet((colors) => ({
  list: {
    paddingBottom: spacing.lg
  },
  listArrival: { flex: 1 },
  listPlacing: { opacity: 0 },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
    marginLeft: WORKTREE_ROW_LAYOUT.textInset,
    marginRight: spacing.lg
  },
  optionSectionGap: {
    height: spacing.xs
  },
  optionGroup: {
    marginBottom: spacing.md
  },
  optionSearch: {
    marginBottom: spacing.sm
  },
  filterRepoDot: {
    width: 8,
    height: 8,
    borderRadius: radii.pill
  }
}))
