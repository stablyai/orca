import { Platform, StyleSheet } from 'react-native'
import { layout, radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const bottomDrawerStylesSheet = themedStyleSheet((colors) => ({
  overlay: {
    ...StyleSheet.absoluteFill,
    zIndex: 1000
  },
  root: {
    flex: 1
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.55)'
  },
  backdropClear: {
    backgroundColor: 'transparent'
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
  // A sheet floats over the screen like a dialog, so it takes the floating radius.
  drawer: {
    backgroundColor: colors.sheetSurface,
    borderTopLeftRadius: radii.floating,
    borderTopRightRadius: radii.floating,
    // Groups sit at Settings' inset, so row text lands at 68 and section headers at 32.
    paddingHorizontal: layout.groupInset,
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: -2 },
        shadowOpacity: 0.2,
        shadowRadius: 10
      },
      android: { elevation: 8 }
    })
  },
  // A chat drawn in a drawer keeps the chat's own canvas and edge-to-edge rows, as desktop's sheet does.
  drawerChat: {
    backgroundColor: colors.chatCanvas,
    paddingHorizontal: 0
  },
  bottomExtensionChat: {
    backgroundColor: colors.chatCanvas
  },
  drawerFill: {
    // Give flex results/dock a height budget; fill height alone leaves staticContent content-sized.
    overflow: 'hidden',
    flexDirection: 'column'
  },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 5,
    borderRadius: radii.pill,
    backgroundColor: colors.textMuted,
    opacity: 0.5
  },
  handleHitArea: {
    alignItems: 'center',
    paddingTop: spacing.sm,
    paddingBottom: spacing.md
  },
  // Gives up height to the sheet's cap so a list the sheet scrolls itself shrinks instead of clipping.
  staticContent: {
    flexShrink: 1,
    minHeight: 0
  },
  staticContentFill: {
    flex: 1
  },
  footer: { marginHorizontal: -layout.groupInset },
  // Lets the drag wrapper give up height to the sheet's max, so its ScrollView scrolls.
  scrollFrame: {
    flexShrink: 1,
    minHeight: 0
  },
  bottomExtension: {
    position: 'absolute',
    bottom: -500,
    left: 0,
    right: 0,
    height: 500,
    backgroundColor: colors.sheetSurface
  }
}))
