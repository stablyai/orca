import type { Translate } from '../../i18n/mobile-i18n'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const accountTextStylesSheet = themedStyleSheet((colors) => ({
  title: { ...type.pageTitle, color: colors.textPrimary },
  largeTitle: { ...type.pageTitle, fontSize: 28, lineHeight: 34, color: colors.textPrimary },
  message: { fontSize: 16, lineHeight: 24, marginTop: spacing.md, color: colors.textSecondary },
  centred: { textAlign: 'center' }
}))

/** Never the computer's name, which comes from a list that nobody confirmed. */
export const updateNeededText = (t: Translate): string =>
  t('account.computers.updateNeeded', 'Some computers need an Orca update to show up here.')
