import { StyleSheet } from 'react-native'
import { themedStyleSheet } from '../../../theme/themed-styles'

// Dock width leaves diff ~380px at 700px breakpoint (KTD2/U4).
export const PR_SIDEBAR_DOCK_WIDTH = 320

// Read by the session's dock column (outside Source Control), which still styles through StyleSheet.
export const mobilePrSidebarStylesSheet = themedStyleSheet((colors) => ({
  dockColumn: {
    width: PR_SIDEBAR_DOCK_WIDTH,
    backgroundColor: colors.bgPanel,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.borderSubtle
  }
}))
