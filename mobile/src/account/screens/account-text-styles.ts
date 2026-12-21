import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const accountTextStylesSheet = themedStyleSheet((colors) => ({
  title: { ...type.pageTitle, fontSize: 26, lineHeight: 32, color: colors.textPrimary },
  largeTitle: { ...type.pageTitle, fontSize: 28, lineHeight: 34, color: colors.textPrimary },
  message: { fontSize: 16, lineHeight: 24, marginTop: spacing.md, color: colors.textSecondary },
  centred: { textAlign: 'center' }
}))
