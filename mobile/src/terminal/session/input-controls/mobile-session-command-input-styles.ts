import { StyleSheet } from 'react-native'

import { spacing } from '../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../theme/themed-styles'
import { textStyles } from '../../../ui/theme/tokens'
import { uiColorsForScheme } from '../../../ui/theme/use-ui-colors'

// Still a sheet: session/mobile-session-styles.ts (outside the terminal) spreads it. Paper colours.
export const mobileSessionCommandInputStylesSheet = themedStyleSheet((_palette, scheme) => {
  const colors = uiColorsForScheme(scheme)
  return {
    createWarningBanner: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.sm,
      backgroundColor: colors.card,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.separator,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm
    },
    // The update notice in the banner's place: its row, then the same dismiss.
    createWarningNotice: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.card,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.separator,
      paddingRight: spacing.lg
    },
    createWarningNoticeRow: { flex: 1, minWidth: 0 },
    createWarningText: {
      flex: 1,
      color: colors.foreground,
      ...textStyles.caption
    },
    createWarningDismiss: {
      width: 24,
      height: 24,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: -4
    }
  } as const
})
