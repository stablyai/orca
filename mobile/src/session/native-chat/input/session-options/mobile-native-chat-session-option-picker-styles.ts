import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../../theme/themed-styles'

export const sessionOptionPickerStylesSheet = themedStyleSheet(() => ({
  // Wraps by this minimum, not its label, so a long name truncates before a mode chip drops a line.
  pillSlot: {
    flexGrow: 1000,
    flexShrink: 1,
    flexBasis: 72,
    minWidth: 0,
    maxWidth: 'max-content'
  },
  sheet: {
    paddingBottom: spacing.xs
  },
  sheetFill: {
    flex: 1,
    minHeight: 0
  },
  header: {
    marginTop: -spacing.xs
  },
  pageTop: {
    height: spacing.sm
  }
}))
