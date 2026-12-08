import { radii, spacing } from '../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../theme/themed-styles'
import { LIST_ROW_PADDING } from '../../../components/list/ListGroup'

// Only the tasks create drawer still reads these; the new-workspace form draws with Paper classes.
export const newWorktreeFormStylesSheet = themedStyleSheet((colors) => ({
  header: {
    marginTop: -spacing.xs
  },
  repoDot: {
    width: 10,
    height: 10,
    borderRadius: radii.pill
  },
  error: {
    color: colors.statusRed,
    fontSize: 13,
    paddingHorizontal: LIST_ROW_PADDING,
    marginTop: spacing.lg
  },
  footer: {
    marginTop: spacing.xl
  }
}))
