import { StyleSheet } from 'react-native'
import { COMPOSER_CONTROL_SIZE } from '../../../components/composer-input/composer-input-styles'
import { GLASS_EDGE_LIT, glassSurface } from '../../../components/glass/glass-surface'
import { DIM_FADE } from '../../../components/motion/dim-fade'
import { feedback, radii, spacing, type, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../theme/themed-styles'

/** The pill's edge and inset: the chat composer's round controls, on a slimmer pill than its field. */
const TOOLBAR_EDGE = 1
const TOOLBAR_INSET = spacing.xs
export const TOOLBAR_HEIGHT = COMPOSER_CONTROL_SIZE + 2 * (TOOLBAR_INSET + TOOLBAR_EDGE)
/** The pill's inset from the screen sides and its gap to the home indicator, as the chat composer's. */
export const TOOLBAR_MARGIN = spacing.md
export const TOOLBAR_LEADING_OFFSET = TOOLBAR_MARGIN + TOOLBAR_EDGE + TOOLBAR_INSET
/** Out to the pill's edge, and halfway to the next item. */
export const TOOLBAR_KEY_REACH = {
  top: TOOLBAR_INSET,
  bottom: TOOLBAR_INSET,
  left: spacing.xxs / 2,
  right: spacing.xxs / 2
}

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

/** A D-pad key: a 44 pt touch target, as the HIG asks of every control. */
const DIRECTION_PAD_KEY = 44
const DIRECTION_PAD_GAP = spacing.xs
export const DIRECTION_PAD_WIDTH = 3 * DIRECTION_PAD_KEY + 2 * DIRECTION_PAD_GAP
const DIRECTION_PAD_HANDLE_HEIGHT = 28
/** The handle and lock reach this far over the terminal, for a 44 pt target on a 28 pt row. */
const DIRECTION_PAD_HANDLE_REACH = DIRECTION_PAD_KEY - DIRECTION_PAD_HANDLE_HEIGHT
/** The Shortcuts panel's inset, the toolbar's margin, so its keys line up with the pill's edge. */
export const PANEL_PADDING = spacing.md
const PANEL_KEY_HEIGHT = 44

export const DIRECTION_PAD_HEIGHT =
  DIRECTION_PAD_HANDLE_HEIGHT + spacing.xs + 3 * DIRECTION_PAD_KEY + 2 * DIRECTION_PAD_GAP

// TextStyle doesn't name it; the page passes it on as CSS.
const HYPHENATED: object = { hyphens: 'auto' }

export const terminalToolbarStylesSheet = themedStyleSheet((colors, scheme) => ({
  // The chat composer's pill: its surface, edge and corner, so the terminal reads as the same app.
  pill: {
    height: TOOLBAR_HEIGHT,
    marginHorizontal: TOOLBAR_MARGIN,
    marginBottom: spacing.sm,
    ...glassSurface('bar', scheme, { backgroundColor: colors.composerSurface }),
    borderWidth: TOOLBAR_EDGE,
    borderColor: GLASS_EDGE_LIT ? 'transparent' : colors.composerBorder,
    borderRadius: radii.button,
    padding: TOOLBAR_INSET,
    flexDirection: 'row',
    alignItems: 'center'
  },
  items: {
    flex: 1,
    minWidth: 0,
    // The pill's whole height, since the row clips what its keys reach for.
    height: COMPOSER_CONTROL_SIZE + 2 * TOOLBAR_INSET,
    marginVertical: -TOOLBAR_INSET
  },
  // Items that fit spread across the pill, so no hole opens before the mic on a wide phone.
  itemsContent: {
    flexGrow: 1,
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.xxs
  },
  itemsDivider: {
    width: StyleSheet.hairlineWidth,
    height: spacing.lgx,
    marginHorizontal: spacing.xs,
    backgroundColor: colors.composerBorder
  },
  // The agent's keys sit in the pill like its other items: no capsule of their own.
  smartGroup: {
    height: COMPOSER_CONTROL_SIZE,
    gap: spacing.xxs,
    paddingLeft: 0,
    paddingRight: 0,
    borderWidth: 0,
    backgroundColor: 'transparent'
  },
  smartKey: {
    height: COMPOSER_CONTROL_SIZE,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm
  },
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0
  },
  // Every item is a round composer control; a word grows it into a capsule.
  item: {
    height: COMPOSER_CONTROL_SIZE,
    minWidth: COMPOSER_CONTROL_SIZE,
    paddingHorizontal: spacing.xsm,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  itemText: {
    color: colors.textPrimary,
    fontSize: 15,
    fontFamily: typography.monoFamily
  },
  customItemText: {
    maxWidth: 120
  },
  // The pill stood on end in the iPhone Duo's side strip.
  rail: {
    flex: 1,
    minHeight: 0,
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md
  },
  railCapsule: { flexShrink: 1, minHeight: 0, alignItems: 'stretch', overflow: 'hidden' },
  railScroll: { flexShrink: 1, minHeight: 0 },
  railItems: { paddingVertical: RAIL_KEY_INSET },
  railItem: {
    alignSelf: 'center',
    width: RAIL_KEY_SIZE,
    height: RAIL_KEY_SIZE,
    paddingHorizontal: 0
  },
  // Cuts the last key in view in half there, which shows that more keys follow.
  railItemShort: { height: RAIL_KEY_SIZE - 3 },
  railItemText: {
    color: colors.textPrimary,
    fontSize: 14.5,
    fontWeight: '500',
    textTransform: 'lowercase'
  },
  railItemTextLong: { fontSize: 11 },
  railCustomText: { fontSize: 11, lineHeight: 13, textAlign: 'center' },
  railSmartGroup: { height: 'auto', flexDirection: 'column', paddingTop: spacing.sm },
  railSmartKey: {
    alignSelf: 'center',
    width: RAIL_KEY_SIZE,
    height: 'auto',
    minHeight: RAIL_KEY_SIZE,
    paddingHorizontal: 0,
    paddingVertical: spacing.xxs,
    backgroundColor: 'transparent'
  },
  // A word wider than the strip breaks in two.
  railSmartWord: { ...HYPHENATED, width: RAIL_KEY_SIZE, fontSize: 11, textAlign: 'center' },
  railDivider: {
    alignSelf: 'center',
    width: spacing.lgx,
    height: StyleSheet.hairlineWidth,
    marginVertical: spacing.xs,
    backgroundColor: colors.composerBorder
  },
  railPad: { height: 112, alignItems: 'stretch' },
  railPadKeys: { flex: 1 },
  railPadRow: { flex: 1, flexDirection: 'row' },
  railPadKey: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  railTrailing: { alignSelf: 'stretch' },
  // An open D-pad or Shortcuts panel: the composer control's fill.
  itemOpen: {
    backgroundColor: colors.composerControl
  },
  // Ctrl or Alt held for the next key, or locked on.
  itemArmed: {
    backgroundColor: colors.accentBlue
  },
  itemTextArmed: {
    color: colors.onAccent
  },
  // A locked modifier keeps a bar under its word, so locked never rests on colour alone.
  lockBar: {
    position: 'absolute',
    bottom: spacing.xsm,
    width: 12,
    height: 2,
    borderRadius: 1,
    backgroundColor: colors.onAccent
  },
  pressed: {
    opacity: feedback.pressedOpacity
  },
  disabled: {
    opacity: feedback.disabledOpacity,
    ...DIM_FADE
  },
  // Dictation or an upload covers the items in place, so the pill never changes size.
  status: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'center'
  },
  hiddenItems: {
    opacity: 0
  },
  // The Shortcuts panel: a card of the pill's surface floating above it.
  panelFrame: {
    paddingHorizontal: TOOLBAR_MARGIN,
    paddingBottom: spacing.sm
  },
  panel: {
    flex: 1,
    ...glassSurface('bar', scheme, {
      borderWidth: TOOLBAR_EDGE,
      borderColor: colors.composerBorder,
      backgroundColor: colors.composerSurface
    }),
    borderRadius: radii.group,
    overflow: 'hidden'
  },
  panelContent: {
    padding: PANEL_PADDING,
    gap: spacing.lg
  },
  panelHeading: {
    ...type.sectionHeader,
    color: colors.textSecondary,
    marginBottom: spacing.sm,
    paddingHorizontal: spacing.xs
  },
  panelGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm
  },
  panelKey: {
    height: PANEL_KEY_HEIGHT,
    minWidth: PANEL_KEY_HEIGHT,
    paddingHorizontal: spacing.md,
    borderRadius: radii.control,
    backgroundColor: colors.composerControl,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xsm
  },
  panelKeyFlex: {
    flex: 1,
    paddingHorizontal: spacing.xs
  },
  panelWord: {
    ...type.rowTitle,
    flex: 1,
    color: colors.textPrimary
  },
  panelCombo: {
    color: colors.textSecondary,
    fontSize: 13,
    fontFamily: typography.monoFamily
  },
  panelKeyText: {
    color: colors.textPrimary,
    fontSize: 14,
    fontFamily: typography.monoFamily
  },
  panelActionText: {
    ...type.rowTitle,
    color: colors.textPrimary,
    flexShrink: 1
  },
  panelCustomKey: {
    maxWidth: '100%'
  },
  panelAddKey: {
    backgroundColor: 'transparent',
    borderWidth: TOOLBAR_EDGE,
    borderColor: colors.composerBorder
  },
  panelAddText: {
    ...type.rowTitle,
    color: colors.textSecondary
  },
  panelSmartGroup: {
    height: 'auto',
    flexWrap: 'wrap',
    alignSelf: 'flex-start'
  },
  // The floating pad.
  padLayer: { zIndex: 30 },
  pad: {
    position: 'absolute',
    width: DIRECTION_PAD_WIDTH,
    alignItems: 'center'
  },
  padHandleRow: {
    height: DIRECTION_PAD_HANDLE_HEIGHT,
    width: '100%',
    alignItems: 'center',
    justifyContent: 'flex-end',
    marginBottom: spacing.xs
  },
  padHandleHit: {
    width: 72,
    height: DIRECTION_PAD_KEY,
    paddingTop: DIRECTION_PAD_HANDLE_REACH,
    alignItems: 'center',
    justifyContent: 'center'
  },
  padGrabber: {
    width: 36,
    height: 5,
    borderRadius: radii.pill,
    backgroundColor: colors.inputBorder
  },
  padGrabberLocked: {
    opacity: feedback.disabledOpacity
  },
  padLock: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: DIRECTION_PAD_KEY,
    height: DIRECTION_PAD_KEY,
    paddingTop: DIRECTION_PAD_HANDLE_REACH,
    alignItems: 'center',
    justifyContent: 'center'
  },
  padRow: {
    flexDirection: 'row',
    gap: DIRECTION_PAD_GAP,
    marginBottom: DIRECTION_PAD_GAP
  },
  padSpacer: {
    width: DIRECTION_PAD_KEY,
    height: DIRECTION_PAD_KEY
  },
  padKey: {
    width: DIRECTION_PAD_KEY,
    height: DIRECTION_PAD_KEY,
    borderRadius: radii.control,
    borderWidth: TOOLBAR_EDGE,
    alignItems: 'center',
    justifyContent: 'center'
  },
  // Arrows sit raised, on the control fill; the other keys sit back, on the pill's surface.
  padArrow: glassSurface('control', scheme, {
    backgroundColor: colors.composerControl,
    borderColor: colors.floatingCardBorder
  }),
  padAction: glassSurface('control', scheme, {
    backgroundColor: colors.composerSurface,
    borderColor: colors.composerBorder
  })
}))
