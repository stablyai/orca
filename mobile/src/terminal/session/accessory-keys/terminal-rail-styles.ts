import { StyleSheet } from 'react-native'
import { spacing } from '../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../theme/themed-styles'

/** A round key in the side strip, and its inset from the capsule's edge, which it reaches out to. */
const RAIL_KEY_SIZE = 42
const RAIL_KEY_INSET = 3
export const RAIL_KEY_REACH = {
  top: 0,
  bottom: 0,
  left: RAIL_KEY_INSET,
  right: RAIL_KEY_INSET
}
/** The Shortcuts panel beside the strip, on a screen wide enough to leave the terminal in view. */
export const RAIL_PANEL_MAX_WIDTH = 420

// TextStyle doesn't name it; the page passes it on as CSS.
const HYPHENATED: object = { hyphens: 'auto' }

/** The toolbar's pill stood on end in the iPhone Duo's side strip. */
export const terminalRailStylesSheet = themedStyleSheet((colors) => ({
  rail: {
    flex: 1,
    minHeight: 0,
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md
  },
  capsule: { flexShrink: 1, minHeight: 0, alignItems: 'stretch', overflow: 'hidden' },
  scroll: { flexShrink: 1, minHeight: 0 },
  items: { paddingVertical: RAIL_KEY_INSET },
  item: {
    alignSelf: 'center',
    width: RAIL_KEY_SIZE,
    height: RAIL_KEY_SIZE,
    paddingHorizontal: 0
  },
  // Cuts the last key in view in half there, which shows that more keys follow.
  itemShort: { height: RAIL_KEY_SIZE - 3 },
  itemText: {
    color: colors.textPrimary,
    fontSize: 14.5,
    fontWeight: '500',
    textTransform: 'lowercase'
  },
  itemTextLong: { fontSize: 11 },
  customText: { fontSize: 11, lineHeight: 13, textAlign: 'center' },
  smartGroup: { height: 'auto', flexDirection: 'column', paddingTop: spacing.sm },
  smartKey: {
    alignSelf: 'center',
    width: RAIL_KEY_SIZE,
    height: 'auto',
    minHeight: RAIL_KEY_SIZE,
    paddingHorizontal: 0,
    paddingVertical: spacing.xxs,
    backgroundColor: 'transparent'
  },
  // A word wider than the strip breaks in two.
  smartWord: { ...HYPHENATED, width: RAIL_KEY_SIZE, fontSize: 11, textAlign: 'center' },
  divider: {
    alignSelf: 'center',
    width: spacing.lgx,
    height: StyleSheet.hairlineWidth,
    marginVertical: spacing.xs,
    backgroundColor: colors.composerBorder
  },
  pad: { height: 112, alignItems: 'stretch' },
  padKeys: { flex: 1 },
  padRow: { flex: 1, flexDirection: 'row' },
  padKey: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  trailing: { alignSelf: 'stretch' }
}))
