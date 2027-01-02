import { Platform, StyleSheet } from 'react-native'
import { layout, radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

/** The button behind a sheet, a menu or an alert. A page's Modal focuses it as it opens, which after typing
 *  would draw a ring around the whole screen; the browser's own ring shows at any width. */
export const BACKDROP_BUTTON = {
  ...StyleSheet.absoluteFill,
  outlineStyle: 'solid',
  outlineWidth: 0
} as const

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
  backdropPressable: BACKDROP_BUTTON,
  frame: {
    flex: 1
  },
  anchor: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  anchorClipped: {
    overflow: 'hidden'
  },
  anchorWide: {
    alignItems: 'center'
  },
  // A sheet floats over the screen like a dialog, so it takes the floating radius.
  drawer: {
    backgroundColor: colors.sheetSurface,
    borderTopLeftRadius: radii.floating,
    borderTopRightRadius: radii.floating,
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
  // With nothing dimmed behind it, the sheet needs an edge of its own.
  drawerUndimmed: {
    borderWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: 0,
    borderColor: colors.composerBorder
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
  handleOverContent: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1 },
  // White in both themes: it sits on the picture, not on the sheet.
  handleOnPicture: { backgroundColor: '#ffffff', opacity: 0.6 },
  // Inside what clips it, so a page can slide edge to edge. Groups sit at Settings' inset, so row text
  // lands at 68 and section headers at 32.
  contentInset: { paddingHorizontal: layout.groupInset },
  // Gives up height to the sheet's cap so a list the sheet scrolls itself shrinks instead of clipping.
  staticContent: {
    flexShrink: 1,
    minHeight: 0
  },
  staticContentFill: {
    flex: 1
  },
  // Lets the drag wrapper give up height to the sheet's max, so its ScrollView scrolls.
  scrollFrame: {
    flexShrink: 1,
    minHeight: 0
  },
  overflows: { overflow: 'visible' },
  bottomExtension: {
    position: 'absolute',
    bottom: -500,
    left: 0,
    right: 0,
    height: 500,
    backgroundColor: colors.sheetSurface
  }
}))
