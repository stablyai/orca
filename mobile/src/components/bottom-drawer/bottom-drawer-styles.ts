import { StyleSheet } from 'react-native'
import { themedStyleSheet } from '../../theme/themed-styles'
import { elevationShadows, radii } from '../../ui/theme/tokens'
import { uiColorsForScheme } from '../../ui/theme/use-ui-colors'

// Paper's custom-sheet chrome for drawers drawn outside BottomDrawer (the new-workspace loading
// drawer); BottomDrawer itself draws the same with className.
export const bottomDrawerStylesSheet = themedStyleSheet((_palette, scheme) => {
  const colors = uiColorsForScheme(scheme)
  return {
    backdrop: {
      ...StyleSheet.absoluteFill,
      backgroundColor: colors.overlay
    },
    backdropPressable: {
      ...StyleSheet.absoluteFill
    },
    anchor: {
      flex: 1,
      justifyContent: 'flex-end'
    },
    anchorWide: {
      alignItems: 'center'
    },
    drawer: {
      backgroundColor: colors.popover,
      borderTopLeftRadius: radii.xl,
      borderTopRightRadius: radii.xl,
      borderCurve: 'circular',
      paddingHorizontal: 16,
      boxShadow: elevationShadows(colors, scheme === 'dark').sheet
    },
    // Paper's grabber: a 32×4 input-coloured handle in a 20 row.
    handle: {
      alignSelf: 'center',
      width: 32,
      height: 4,
      borderRadius: 9999,
      backgroundColor: colors.input
    },
    handleHitArea: {
      alignItems: 'center',
      height: 20,
      paddingTop: 8
    }
  }
})
