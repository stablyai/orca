import { Platform, StyleSheet } from 'react-native'
import { SHEET_FLOAT_GAP } from './bottom-drawer-constants'
import { GLASS_ON, glassSurface } from '../glass/glass-surface'
import { layout, radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const bottomDrawerStylesSheet = themedStyleSheet((colors, scheme) => ({
  overlay: {
    ...StyleSheet.absoluteFill,
    zIndex: 1000
  },
  root: {
    flex: 1
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    // Glass shows the screen behind it, so it needs less dimming to stand off it.
    backgroundColor: GLASS_ON ? 'rgba(0,0,0,0.36)' : 'rgba(0,0,0,0.55)'
  },
  backdropClear: {
    backgroundColor: 'transparent'
  },
  // A page's Modal focuses it as the sheet opens, which after typing would draw a ring around the whole screen.
  backdropPressable: {
    ...StyleSheet.absoluteFill,
    // The browser's own style draws at any width.
    outlineStyle: 'solid',
    outlineWidth: 0
  },
  frame: {
    flex: 1
  },
  anchor: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  anchorWide: {
    alignItems: 'center'
  },
  drawer: {
    backgroundColor: colors.sheetSurface,
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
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
  // A sheet as tall as the screen stays solid, as iOS's large ones do.
  drawerGlass: glassSurface('sheet', scheme, {}),
  // Shorter than the screen, a sheet floats clear of its edges with every corner round.
  drawerFloating: {
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
    borderBottomLeftRadius: radii.sheet,
    borderBottomRightRadius: radii.sheet,
    overflow: 'hidden'
  },
  floatGap: { paddingHorizontal: SHEET_FLOAT_GAP, paddingBottom: SHEET_FLOAT_GAP },
  footer: { position: 'absolute', left: 0, right: 0, bottom: 0 },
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
